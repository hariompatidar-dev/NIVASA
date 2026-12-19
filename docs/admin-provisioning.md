# First administrator

Public registration always creates a regular user account. To grant administrator access, first register the account through the application, then run this command from the project root:

```sh
node scripts/promote-admin.js <existing-username>
```

For example, replace `<existing-username>` with the account's exact username. The command reads `ATLASDB_URL` from the environment or the local `.env` file, checks that the account exists, and updates its role through the same serialized transaction used by the admin role controls. It does not print database credentials or promote the first registered user automatically.

The configured MongoDB deployment must support transactions (such as an Atlas replica set) for administrator role changes and this command to run.
