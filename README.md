# NIVASA

Full-stack real-estate discovery and property management platform.

NIVASA lets people browse homes for sale or rent, save favourites and contact owners. Owners manage their listings and enquiries. Administrators review submissions before they appear in public search.

## Explore the platform

- Combine location, property type, price, room and area filters. Compare prices within a selected currency across 23 supported currencies. Area filters match the selected unit, either square feet or square metres.
- View photos and map locations, save properties and leave reviews on approved listings.
- Create and edit property listings with multiple photos. Ordinary submissions start pending and require administrator approval.
- Manage enquiries privately and moderate listings through the admin panel.

The server uses Node.js, Express, MongoDB and Mongoose. EJS and Bootstrap render the interface. Passport authenticates users, with sessions stored in MongoDB through connect-mongo. Multer streams image uploads to Cloudinary.

## Local setup

From the project root, use Node.js 24.24.0 as pinned in `.nvmrc`. The supported range is Node 24.24.0 through the end of the 24.x line.

```sh
nvm use
npm ci
```

Configure the process environment privately. Use a dedicated development database and keep all credentials out of Git.

| Variable | Purpose |
| --- | --- |
| `ATLASDB_URL` | Application MongoDB database |
| `SESSION_SECRET` | Random session signing secret of at least 32 characters |
| `SESSION_STORE_SECRET` | Session storage secret of at least 32 characters. Defaults to the signing secret. Use a separate value in production. |
| `CLOUD_NAME`, `CLOUD_API_KEY`, `CLOUD_API_SECRET` | Cloudinary configuration for property photos |
| `PORT` | HTTP port, defaulting to 8080 |
| `NODE_ENV` | Runtime mode for local or production use |
| `MONGODB_TEST_URI` | Dedicated integration and demonstration database only |

Run `npm start` and open [NIVASA locally](http://localhost:8080). Register a user account. Follow the [administrator provisioning guide](docs/admin-provisioning.md) to promote an existing account for moderation.

## Testing

Run `npm test` to execute the Node.js test suite. Database integration tests skip when `MONGODB_TEST_URI` is absent. For integration coverage, supply it in the process environment for an isolated database named `nivasa_test`. Never use production data for tests.

## Demo inventory

The collection includes 40 fictional properties across five geographic groups, split evenly between sales and monthly rentals. Prices are illustrative and map pins are approximate. Each listing displays **DEMO PROPERTY — ILLUSTRATIVE ONLY** and identifies its owner as **NIVASA Demo Collection**. Visitors can save favourites. Enquiries are disabled.

To preview the inventory, supply `MONGODB_TEST_URI` for `nivasa_test` and replace `USERNAME` with an existing ordinary user in that database.

```sh
npm run seed:demo -- --dry-run --owner-username=USERNAME
```

The preview makes no writes. An explicit import creates missing demo listings as approved and preserves existing records. See the [inventory guide and photo credits](docs/demo-inventory.md) for import instructions, image sources and attribution.

## Deploying to Render

1. Connect the published NIVASA repository to a new Node.js web service. Select the same Node.js version as local development.
2. Use `npm ci` for the build and `npm start` for the start command.
3. Configure production mode, the application database, session secrets and Cloudinary through the service environment. Use the platform-provided port. Leave test configuration unset.
4. Allow database access from the service and verify HTTPS, login, listing approval, search and photo uploads before opening access to users.

Keep administrator provisioning and demo imports out of build and startup commands.
