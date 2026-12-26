const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

// Use isolated, in-memory test sessions and never send email during tests.
Object.assign(process.env, {
    SESSION_SECRET: 'local-integration-test-secret',
    SMTP_HOST: '',
    SMTP_USER: '',
    SMTP_PASS: '',
    SMTP_FROM: ''
});

const app = require('../server');

test('patient and doctor portal workflow', async t => {
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;

    function client() {
        let cookie = '';
        return async (path, form) => {
            const headers = cookie ? { cookie } : {};
            const response = await fetch(origin + path, {
                method: form === undefined ? 'GET' : 'POST',
                headers,
                body: form === undefined ? undefined : new URLSearchParams(form),
                redirect: 'manual'
            });
            const sessionCookie = response.headers.getSetCookie()
                .find(value => value.startsWith('connect.sid='));
            if (sessionCookie) cookie = sessionCookie.split(';')[0];
            return {
                status: response.status,
                location: response.headers.get('location'),
                body: await response.text()
            };
        };
    }

    function redirected(response, location) {
        assert.equal(response.status, 302);
        assert.equal(response.location, location);
    }

    const patient = client();
    const secondPatient = client();
    const doctor = client();
    const secondDoctor = client();
    const guest = client();
    const password = 'sample-test-password';
    const patientEmail = 'patient@example.test';
    const doctorEmail = 'doctor@example.test';
    const patientLogin = { email: patientEmail, password, userRole: 'patient' };
    const doctorLogin = { email: doctorEmail, password, userRole: 'doctor' };

    await t.test('registration, login and protected routes', async () => {
        redirected(await guest('/'), '/login');
        assert.equal((await guest('/login')).status, 200);
        assert.equal((await guest('/register')).status, 200);
        redirected(await guest('/patient/request-refill', {}), '/login');
        redirected(await guest('/doctor/add-distributor', {}), '/login');

        redirected(await patient('/register', {
            ...patientLogin, name: 'Sample Patient'
        }), '/login');
        redirected(await secondPatient('/register', {
            ...patientLogin, email: 'other@example.test', name: 'Sample Patient'
        }), '/login');
        redirected(await doctor('/register', {
            ...doctorLogin, name: 'Sample Doctor'
        }), '/login');
        redirected(await secondDoctor('/register', {
            ...doctorLogin, email: 'other-doctor@example.test', name: 'Other Doctor'
        }), '/login');

        redirected(await guest('/register', {
            ...patientLogin, email: 'PATIENT@example.test', name: 'Duplicate'
        }), '/register');
        assert.match((await guest('/register')).body, /already exists/);

        redirected(await patient('/login', { ...patientLogin, password: 'wrong' }), '/login');
        assert.match((await patient('/login')).body, /Invalid email or password/);
        redirected(await patient('/login', { ...patientLogin, userRole: 'doctor' }), '/login');
        assert.match((await patient('/login')).body, /Login doesn/);
        redirected(await patient('/login', { ...patientLogin, email: 'PATIENT@example.test' }), '/patient');
        redirected(await secondPatient('/login', { ...patientLogin, email: 'other@example.test' }), '/patient');
        redirected(await doctor('/login', doctorLogin), '/doctor');
        redirected(await secondDoctor('/login', { ...doctorLogin, email: 'other-doctor@example.test' }), '/doctor');

        assert.equal((await doctor('/patient')).status, 403);
        assert.equal((await doctor('/patient/update-health-record', {})).status, 403);
        assert.equal((await patient('/doctor')).status, 403);
        assert.equal((await patient('/doctor/manage-patients', {})).status, 403);
        redirected(await patient('/'), '/patient');
    });

    await t.test('refill and health records remain separate for patients with the same name', async () => {
        const request = {
            prescription: 'Sample prescription A', quantity: '2',
            distributor: 'Example Distributor', reason: 'Sample reason'
        };
        assert.equal((await patient('/patient/request-refill', { ...request, quantity: '0' })).status, 400);
        redirected(await patient('/patient/request-refill', request), '/patient');
        redirected(await secondPatient('/patient/request-refill', {
            ...request, prescription: 'Sample prescription B'
        }), '/patient');
        redirected(await patient('/patient/update-health-record', {
            age: '30', weight: '70.5', height: '170', gender: 'other', allergies: 'Sample allergy'
        }), '/patient');

        const firstPage = await patient('/patient');
        assert.equal(firstPage.status, 200);
        assert.match(firstPage.body, /Sample prescription A/);
        assert.match(firstPage.body, /Sample allergy/);
        assert.match(firstPage.body, /value="70.5"/);
        assert.doesNotMatch(firstPage.body, /Sample prescription B/);

        const secondPage = await secondPatient('/patient');
        assert.equal(secondPage.status, 200);
        assert.match(secondPage.body, /Sample prescription B/);
        assert.doesNotMatch(secondPage.body, /Sample prescription A|Sample allergy/);
    });

    let patientId;
    let requestId;
    await t.test('doctor selects patients and updates only managed requests', async () => {
        const page = await doctor('/doctor');
        assert.equal(page.status, 200);
        const selected = [...page.body.matchAll(/name="patientIds" value="([^"]+)"/g)];
        assert.equal(selected.length, 2);
        patientId = selected[0][1];

        assert.equal((await doctor('/doctor/manage-patients', { patientIds: 'unknown' })).status, 400);
        redirected(await doctor('/doctor/manage-patients', {
            patientIds: patientId
        }), '/doctor');

        const managed = await doctor('/doctor');
        assert.equal(managed.status, 200);
        assert.match(managed.body, /Sample prescription A/);
        assert.match(managed.body, /Sample allergy/);
        assert.doesNotMatch(managed.body, /Sample prescription B/);
        requestId = managed.body.match(/name="requestId" value="([^"]+)"/)[1];
        const update = { patientId, requestId, status: 'Approved', notes: 'Sample notes' };

        assert.equal((await secondDoctor('/doctor/update-request-status', update)).status, 404);
        assert.equal((await doctor('/doctor/update-request-status', { ...update, status: 'Invalid' })).status, 400);
        redirected(await doctor('/doctor/update-request-status', update), '/doctor');

        const updatedPatient = await patient('/patient');
        assert.match(updatedPatient.body, /Approved/);
        assert.match(updatedPatient.body, /Sample Doctor/);
        assert.match(updatedPatient.body, /Sample notes/);

        const reviewed = await doctor('/doctor');
        assert.equal(reviewed.status, 200);
        assert.match(reviewed.body, /Approved/);
        assert.doesNotMatch(reviewed.body, /name="requestId"/);

        redirected(await doctor('/doctor/manage-patients', [
            ['patientIds', patientId], ['patientIds', selected[1][1]]
        ]), '/doctor');
        const bothManaged = await doctor('/doctor');
        assert.match(bothManaged.body, /Sample prescription B/);
        const secondRequestId = bothManaged.body.match(/name="requestId" value="([^"]+)"/)[1];
        redirected(await doctor('/doctor/update-request-status', {
            patientId: selected[1][1], requestId: secondRequestId,
            status: 'Denied', notes: 'Sample denial'
        }), '/doctor');
        assert.match((await secondPatient('/patient')).body, /Sample denial/);
        assert.match((await secondPatient('/patient')).body, /Denied/);
        redirected(await doctor('/doctor/manage-patients', {}), '/doctor');
        const cleared = await doctor('/doctor');
        assert.equal(cleared.status, 200);
        assert.doesNotMatch(cleared.body, /Sample prescription A|Sample prescription B/);
    });

    await t.test('distributor management and logout', async () => {
        redirected(await doctor('/doctor/add-distributor', {
            name: 'Example Distributor', address: 'Sample Street', phone: '555-0100',
            email: 'distributor@example.test', contactPerson: 'Sample Contact'
        }), '/doctor');
        assert.match((await doctor('/doctor')).body, /Example Distributor/);
        redirected(await doctor('/logout?_method=DELETE', {}), '/login');
        redirected(await doctor('/doctor'), '/login');
        redirected(await patient('/logout?_method=DELETE', {}), '/login');
        redirected(await patient('/patient'), '/login');
    });
});
