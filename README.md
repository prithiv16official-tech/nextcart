# NexCart

Discover. Shop. Simplify.

A development electronics store with a customer SPA, separate administrator layout and a persistent PostgreSQL API. Product illustrations, prices and stock are demonstrations. No payment or shipment occurs outside the application.

## Windows quick start

Use Node.js 24, npm, Git and PostgreSQL 16. From the directory containing this README, create two empty databases owned by your local PostgreSQL user. In pgAdmin or psql execute each statement separately against the maintenance database.

```sql
CREATE DATABASE nexcart;
CREATE DATABASE nexcart_test;
```

```powershell
Copy-Item backend/.env.example .env
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Edit the root .env with your local PostgreSQL URL for nexcart, including an encoded password, and set JWT_SECRET to the generated value. Use http://localhost:5180 as ORIGIN and port 4080 for the API. Leave the cloud and admin variables blank for local browsing. Do not overwrite a configured .env. The frontend uses /api/v1 by default. The optional frontend/.env may contain VITE_API only. Node loads the root .env for server processes, including the backend workspace.

```powershell
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

Open [the storefront](http://localhost:5180) and register a customer. Use the exact host shown so the browser origin matches. The seed is local-only and creates 10 categories and 32 example products without sample accounts, transactions or endorsements. It skips existing slugs. A separate workstation needs its own database. No Docker or cloud service is required. Stop the server before reinstalling dependencies on Windows.

## Administrator

The public signup endpoint always creates a customer. Provision a fresh administrator email through a private terminal in the root directory. Use a unique 14–72 byte password. Existing customers cannot be promoted by this command.

```powershell
$env:ADMIN_EMAIL = Read-Host "New administrator email"
$env:ADMIN_PASSWORD = [Net.NetworkCredential]::new('', (Read-Host "Password" -AsSecureString)).Password
try { npm run admin } finally { Remove-Item Env:ADMIN_PASSWORD, Env:ADMIN_EMAIL }
```

Sign in at /login and open /admin. No default administrator credentials are included. For products, choose a category and upload images or enter HTTPS URLs one per line. Specifications are JSON with string values. An HTTPS value can serve as a datasheet. CSV import accepts up to 100 rows per transaction using the exported column names, category IDs, JSON arrays for images and tags, and a JSON object for specifications. Match by SKU. Inventory edits record a movement.

## Checks

The test runner selects a separate database by appending _test to the development database name unless TEST_DATABASE_URL explicitly points to a database ending in _test. Never supply production credentials. Migrate the test database first. Example for the default local URL with no query parameters, in a fresh terminal with no DATABASE_URL override.

```powershell
$line = (Get-Content .env | Where-Object { $_ -match '^DATABASE_URL=' })[0]
$env:DATABASE_URL = $line.Substring(13) + '_test'
try { npm run db:migrate } finally { Remove-Item Env:DATABASE_URL }
npm run lint
npm run test
npm run build
```

To repeat browser QA, stop the normal server, select the same migrated _test DATABASE_URL in two terminals, then run npm run db:seed and npm run dev in the first. Run node backend/tests/browser.mjs in the second with Chrome installed. This generates test-only accounts and orders. Close both terminals after stopping the test server. Test databases retain their fixtures. Build output is frontend/dist. The server runs TypeScript through tsx.

## Repository

- frontend/src contains App.tsx, stores, components, styles and pages for storefront, auth, account and admin. Local artwork is in frontend/public/products.
- backend/src contains app.ts, server.ts, config, API routes and services. Prisma models, migrations and controlled seeds are in backend/prisma. API and browser tests live in backend/tests, with component tests in frontend/tests.
- docs contains [architecture](docs/ARCHITECTURE.md), [API usage](docs/API.md), [OpenAPI](docs/openapi.json), [deployment instructions](docs/DEPLOYMENT.md) and [verification notes](docs/REPORT.md).
- Root files include npm scripts, workspace lockfile, Netlify and Render templates, GitHub Actions and the implementation checklist.

React, Vite, TypeScript, Tailwind CSS, React Router, TanStack Query, Zustand, React Hook Form, Zod, Lucide, Framer Motion, Sonner and Recharts drive the storefront. The API uses Express, Prisma, PostgreSQL, bcrypt, JWT, Helmet, rate limiting, Multer and Sharp. Dependencies are shared at workspace root. GitHub publication and cloud deployment are intentionally separate.
