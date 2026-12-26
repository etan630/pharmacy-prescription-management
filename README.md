# Pharmacy Prescription Management

A Node.js and Express web app with separate patient and doctor portals. Patients can request prescription refills and update health records. Doctors can manage patients, approve or deny refill requests, and maintain a distributor list.

## Prerequisites

- Node.js 22 or newer and npm
- An SMTP account (optional, for email notifications)

If `bcrypt` needs to compile from source during installation, install Python 3 and your platform’s C/C++ build tools.

## Getting started

Clone the repository and install its dependencies:

```bash
git clone https://github.com/etan630/pharmacy-prescription-management.git
cd pharmacy-prescription-management
npm ci
cp .env.example .env
```

On Windows, use `copy .env.example .env` in Command Prompt.

Generate a session secret:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Paste the generated value into `SESSION_SECRET` in `.env`. Keep this file private.

### Environment variables

| Variable | Description |
| --- | --- |
| `SESSION_SECRET` | Required. Use the generated secret above to sign session cookies. |
| `PORT` | Local server port. Defaults to `3000`. |
| `SMTP_HOST` | SMTP hostname from your email provider. |
| `SMTP_PORT` | Provider's SMTP port. Defaults to `587` (STARTTLS); use `465` for implicit TLS. |
| `SMTP_USER` | SMTP username from your provider. |
| `SMTP_PASS` | SMTP password, app password or SMTP-specific credential from your provider. |
| `SMTP_FROM` | Sender email address authorized by your provider. |

Email notifications are optional. To enable them, obtain SMTP credentials from a provider that supports username/password authentication over TLS and fill in the SMTP settings above. Otherwise, leave `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` blank. Refill status updates still work without email.

If a value contains characters such as `#` or spaces, enclose it in quotes in `.env`.

## Run the app

```bash
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) (or use the port configured in `.env`).

For development with automatic server restarts:

```bash
npm run devStart
```

No separate frontend build or database setup is needed. EJS renders pages on the server, and Bootstrap is loaded from a CDN.

## Try the workflow

1. Register a patient account and log in as a patient.
2. Submit a refill request and update the health record using sample data.
3. Log out, register a doctor account with a different email, and log in as a doctor.
4. Select the patient under **Manage Patients** and save the selection.
5. Enter notes and approve or deny the request under **Prescription Management**. You can also add a distributor.
6. Log back in as the patient to view the updated request status and notes.

## Tests

Run the integration tests:

```bash
npm test
```

The tests cover registration, login, access control, patient assignments, health records, refill status changes and distributor management. They do not require SMTP credentials or a database.

**Limitations:** This is a local demo. Accounts, health records, refill requests, distributors and sessions are stored in memory and reset whenever the server restarts. Doctor accounts are self-registered and can select any registered patient. Do not use real patient information or deploy this application as a production healthcare system.
