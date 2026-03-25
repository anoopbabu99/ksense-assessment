import 'dotenv/config';

const BASE_URL = 'https://assessment.ksensetech.com/api';
const API_KEY = process.env.API_KEY;

/**
 * automatically retries on 429, 500, and 503 errors:
 */
async function fetchWithRetry(url, options = {}, maxRetries = 5) {
    const delay = (ms) => new Promise(res => setTimeout(res, ms));

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            const response = await fetch(url, options);

            if (response.ok) {
                return await response.json();
            }

            // If we hit a rate limit (429) or server error (500/503), trigger it:
            if ([429, 500, 503].includes(response.status)) {
                console.warn(`[Attempt ${attempt}/${maxRetries}] API returned ${response.status}. Retrying in ${attempt * 1000}ms...`);
                await delay(attempt * 1000); //backoff
                continue; 
            }

            throw new Error(`API failed with status ${response.status}: ${response.statusText}`);

        } catch (error) {
            if (attempt === maxRetries) {
                console.error(`Failed after ${maxRetries} attempts.`);
                throw error;
            }
            console.warn(`[Attempt ${attempt}/${maxRetries}] Network error. Retrying...`);
            await delay(attempt * 1000);
        }
    }
}

/**
 * get patients
 */
async function fetchAllPatients() {
    let allPatients = [];
    let currentPage = 1;
    let totalPages = 1;
    const limit = 20;   // I maximized the limit to reduce the total requests...

    console.log('Starting patient data harvest...');

    while (currentPage <= totalPages) {
        const url = `${BASE_URL}/patients?page=${currentPage}&limit=${limit}`;
        console.log(`Fetching page ${currentPage} of ${totalPages}...`);

        const data = await fetchWithRetry(url, {
            method: 'GET',
            headers: {
                'x-api-key': API_KEY
            }
        });

        if (data && data.data) {
            allPatients.push(...data.data);
        }

        if (data && data.pagination) {
            totalPages = data.pagination.totalPages;
        }

        currentPage++;
    }

    console.log(`\nNumber of patients fetched: ${allPatients.length}`);
    return allPatients;
}

/**
 * safety:
 */
function parseValidNumber(val) {
    if (val === null || val === undefined) return NaN;
    if (typeof val === 'string' && val.trim() === '') return NaN;
    const num = Number(val);
    return isNaN(num) ? NaN : num;
}

/**
 * calculates scores:
 */
function analyzePatients(patients) {
    const high_risk_patients = [];
    const fever_patients = [];
    const data_quality_issues = [];

    for (const patient of patients) {
        const { patient_id, age, blood_pressure, temperature } = patient;
        let hasQualityIssue = false;

        // --- 1. Age Risk:
        let ageScore = 0;
        const parsedAge = parseValidNumber(age);
        if (isNaN(parsedAge)) {
            hasQualityIssue = true;
        } else {
            if (parsedAge < 40) ageScore = 0;
            else if (parsedAge >= 40 && parsedAge <= 65) ageScore = 1;
            else if (parsedAge > 65) ageScore = 2;
        }

        // --- 2. Temperature Risk:
        let tempScore = 0;
        const parsedTemp = parseValidNumber(temperature);
        if (isNaN(parsedTemp)) {
            hasQualityIssue = true;
        } else {
            if (parsedTemp <= 99.5) tempScore = 0;
            else if (parsedTemp >= 99.6 && parsedTemp <= 100.9) tempScore = 1;
            else if (parsedTemp >= 101.0) tempScore = 2;
            if (parsedTemp >= 99.6) fever_patients.push(patient_id);
        }

        // --- 3. Blood Pressure Risk:
        let bpScore = 0;
        if (!blood_pressure || typeof blood_pressure !== 'string' || !blood_pressure.includes('/')) {
            hasQualityIssue = true;
        } else {
            const [sysStr, diaStr] = blood_pressure.split('/');
            const sys = parseValidNumber(sysStr);
            const dia = parseValidNumber(diaStr);

            if (isNaN(sys) || isNaN(dia)) {
                hasQualityIssue = true;
            } else {
                // the and or logic:
                let sysScore = 0;
                if (sys < 120) sysScore = 0;         
                else if (sys <= 129) sysScore = 1;   
                else if (sys <= 139) sysScore = 2;   
                else sysScore = 3;                   

                let diaScore = 0;
                if (dia < 80) diaScore = 0;          
                else if (dia <= 89) diaScore = 2;    
                else diaScore = 3;                   

                bpScore = Math.max(sysScore, diaScore);
            }
        }

        // --- 4. analyse:
        if (hasQualityIssue) {
            data_quality_issues.push(patient_id);
        }

        const totalRiskScore = bpScore + tempScore + ageScore;
        
        if (totalRiskScore >= 4) {
            high_risk_patients.push(patient_id);
        }
    }

    return {
        high_risk_patients,
        fever_patients,
        data_quality_issues
    };
}

/**
 * Submit:
 */
async function submitAssessment(results) {
    console.log('\nSubmitting assessment...');
    const url = `${BASE_URL}/submit-assessment`;

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': API_KEY
            },
            body: JSON.stringify(results)
        });

        const data = await response.json();

        if (response.ok) {
            console.log('\nSubmission Successful:\n');
            console.log(JSON.stringify(data, null, 2));
        } else {
            console.error('\nAPI rejected the submission:', data);
        }
    } catch (error) {
        console.error('\nNetwork error during submission:', error.message);
    }
}

/**
 * The master function that runs our chunks in order.
 */
async function main() {
    try {
        console.log('--- STARTING HEALTHCARE ASSESSMENT ---');

        // 1. Harvest all data
        const allPatients = await fetchAllPatients();

        // 2. Process and score the data
        const finalResults = analyzePatients(allPatients);

        console.log('\nAnalysis Complete. Found:');
        console.log(`- High Risk Patients: ${finalResults.high_risk_patients.length}`);
        console.log(`- Fever Patients:     ${finalResults.fever_patients.length}`);
        console.log(`- Data Quality Issues: ${finalResults.data_quality_issues.length}`);

        // 3. Submit to the API
        await submitAssessment(finalResults);

        console.log('\n--- SCRIPT COMPLETE ---');

    } catch (error) {
        console.error('\nError:', error.message);
    }
}

main();