const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const express = require('express');
const bcrypt = require('bcrypt');
const passport = require('passport');
const initializePassport = require('./passport-config');
const flash = require('express-flash');
const session = require('express-session');
const methodOverride = require('method-override');
const { v4: uuidv4 } = require('uuid');
const nodemailer = require('nodemailer');

const app = express();
const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret || !sessionSecret.trim()) {
    throw new Error('Set SESSION_SECRET in .env before starting the server.');
}

const { SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
const smtpPort = Number(process.env.SMTP_PORT || 587);
let transporter;

if (SMTP_HOST || SMTP_USER || SMTP_PASS || SMTP_FROM) {
    if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS || !SMTP_FROM ||
        !Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
        throw new Error('Set SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM and a valid SMTP_PORT to enable email.');
    }
    transporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: smtpPort,
        secure: smtpPort === 465,
        requireTLS: smtpPort !== 465,
        auth: { user: SMTP_USER, pass: SMTP_PASS }
    });
}

function sendStatusEmail(email, status) {
    if (!transporter) return;

    transporter.sendMail({
        from: SMTP_FROM,
        to: email,
        subject: 'Status Update',
        text: `Your prescription request status changed to "${status}". Check it out on your portal.`
    }).catch(error => {
        console.error('Status email could not be sent:', error.code || 'SMTP error');
    });
}

// In-memory data storage
const users = [];
const patients = [];
const doctors = [];
const distributors = [];

const normalizeEmail = email => typeof email === 'string' ? email.trim().toLowerCase() : '';

initializePassport(
    passport,
    email => users.find(user => user.email === normalizeEmail(email)),
    id => users.find(user => user.id === id)
);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: false }));
app.use(session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: { sameSite: 'lax', httpOnly: true }
}));
app.use(flash());
app.use(passport.initialize());
app.use(passport.session());
app.use(methodOverride('_method'));

function requireRole(role) {
    return (req, res, next) => {
        if (!req.isAuthenticated()) return res.redirect('/login');
        if (req.user.userType !== role) return res.sendStatus(403);
        next();
    };
}

function checkNotAuthenticated(req, res, next) {
    if (req.isAuthenticated()) return res.redirect('/' + req.user.userType);
    next();
}

function hasRequiredFields(body, fields) {
    return fields.every(field => typeof body[field] === 'string' && body[field].trim());
}

app.get('/', (req, res) => {
    res.redirect(req.isAuthenticated() ? '/' + req.user.userType : '/login');
});

// Patient routes
app.get('/patient', requireRole('patient'), (req, res) => {
    const patient = patients.find(p => p.id === req.user.id);
    res.render('patient', { name: req.user.name, patient });
});

app.post('/patient/request-refill', requireRole('patient'), (req, res) => {
    const { prescription, quantity, distributor, reason } = req.body;
    if (!hasRequiredFields(req.body, ['prescription', 'quantity', 'distributor', 'reason']) ||
        !Number.isSafeInteger(Number(quantity)) || Number(quantity) < 1) {
        return res.status(400).send('Enter a prescription, positive whole-number quantity, distributor and reason.');
    }

    const patient = patients.find(p => p.id === req.user.id);
    patient.requests.push({
        id: uuidv4(),
        prescription,
        quantity,
        distributor,
        reason,
        status: 'Not Seen',
        notes: ''
    });
    res.redirect('/patient');
});

app.post('/patient/update-health-record', requireRole('patient'), (req, res) => {
    const { age, weight, height, gender, allergies } = req.body;
    if (!hasRequiredFields(req.body, ['age', 'weight', 'height', 'gender', 'allergies']) ||
        !Number.isSafeInteger(Number(age)) || Number(age) < 0 ||
        !Number.isFinite(Number(weight)) || Number(weight) <= 0 ||
        !Number.isFinite(Number(height)) || Number(height) <= 0 ||
        !['male', 'female', 'other'].includes(gender)) {
        return res.status(400).send('Enter a valid health record.');
    }

    const patient = patients.find(p => p.id === req.user.id);
    patient.healthRecord = { age, weight, height, gender, allergies };
    res.redirect('/patient');
});

// Doctor routes
app.get('/doctor', requireRole('doctor'), (req, res) => {
    const doctor = doctors.find(d => d.id === req.user.id);
    const managedPatients = doctor.patients;
    const allRequests = managedPatients.flatMap(patient =>
        patient.requests.map(request => ({ ...request, patientName: patient.name }))
    );

    res.render('doctor', {
        name: req.user.name,
        patients: managedPatients,
        allPatients: patients,
        distributors,
        allRequests
    });
});

app.post('/doctor/manage-patients', requireRole('doctor'), (req, res) => {
    const doctor = doctors.find(d => d.id === req.user.id);
    const { patientIds } = req.body;
    const ids = new Set(patientIds === undefined ? [] : [].concat(patientIds));
    const selected = patients.filter(patient => ids.has(patient.id));
    if (selected.length !== ids.size) return res.status(400).send('Invalid patient selection.');

    doctor.patients = selected;
    res.redirect('/doctor');
});

app.post('/doctor/update-request-status', requireRole('doctor'), (req, res) => {
    const { requestId, status, patientId, notes } = req.body;
    if (!['Approved', 'Denied'].includes(status) ||
        (notes !== undefined && typeof notes !== 'string')) {
        return res.status(400).send('Select a valid request status.');
    }

    const doctor = doctors.find(d => d.id === req.user.id);
    const patient = doctor.patients.find(p => p.id === patientId);
    if (!patient) return res.status(404).send('Managed patient not found');

    const request = patient.requests.find(r => r.id === requestId);
    if (!request) return res.status(404).send('Request not found');

    const statusChanged = request.status !== status;
    request.status = status;
    request.approvedBy = req.user.name;
    request.notes = notes || '';
    if (statusChanged) sendStatusEmail(patient.email, status);
    res.redirect('/doctor');
});

app.post('/doctor/add-distributor', requireRole('doctor'), (req, res) => {
    const { name, address, phone, email, contactPerson } = req.body;
    if (!hasRequiredFields(req.body, ['name', 'address', 'phone', 'email', 'contactPerson'])) {
        return res.status(400).send('Complete all distributor fields.');
    }
    distributors.push({ name, address, phone, email, contactPerson });
    res.redirect('/doctor');
});

app.get('/login', checkNotAuthenticated, (req, res) => {
    res.render('login');
});

app.get('/register', checkNotAuthenticated, (req, res) => {
    res.render('register');
});

app.post('/login', checkNotAuthenticated, (req, res, next) => {
    passport.authenticate('local', (err, user) => {
        if (err) return next(err);
        if (!user) {
            req.flash('error', 'Invalid email or password');
            return res.redirect('/login');
        }
        if (user.userType !== req.body.userRole) {
            req.flash('error', "Login doesn't exist under user type");
            return res.redirect('/login');
        }
        req.logIn(user, err => {
            if (err) return next(err);
            res.redirect('/' + user.userType);
        });
    })(req, res, next);
});

app.post('/register', checkNotAuthenticated, async (req, res, next) => {
    const { name, password, userRole } = req.body;
    const email = normalizeEmail(req.body.email);
    if (typeof name !== 'string' || !name.trim() ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        typeof password !== 'string' || !password.trim() || Buffer.byteLength(password) > 72 ||
        !['doctor', 'patient'].includes(userRole)) {
        req.flash('error', 'Enter a valid name, email, password (up to 72 bytes) and role.');
        return res.redirect('/register');
    }

    try {
        if (users.some(user => user.email === email)) {
            req.flash('error', 'An account with that email already exists.');
            return res.redirect('/register');
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        // Recheck after hashing to prevent concurrent duplicate registrations.
        if (users.some(user => user.email === email)) {
            req.flash('error', 'An account with that email already exists.');
            return res.redirect('/register');
        }

        const newUser = {
            id: uuidv4(),
            name: name.trim(),
            email,
            password: hashedPassword,
            userType: userRole
        };
        users.push(newUser);

        if (userRole === 'doctor') {
            doctors.push({ id: newUser.id, name: newUser.name, patients: [] });
        } else {
            patients.push({ id: newUser.id, name: newUser.name, email, requests: [], healthRecord: {} });
        }
        res.redirect('/login');
    } catch (error) {
        next(error);
    }
});

app.delete('/logout', (req, res, next) => {
    req.logout(err => {
        if (err) return next(err);
        res.redirect('/login');
    });
});

if (require.main === module) {
    const port = Number(process.env.PORT || 3000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('PORT must be an integer between 1 and 65535.');
    }
    app.listen(port, '127.0.0.1', () => {
        console.log(`Server started at http://127.0.0.1:${port}`);
        if (!transporter) console.log('Email notifications are disabled.');
    });
}

module.exports = app;
