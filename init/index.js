// The original Wanderlust demo seeder deleted every listing before importing
// travel fixtures. Those records do not match the NIVASA property schema.
// Keep this entry point inert so it cannot erase a real property collection.
if (require.main === module) {
  console.error("The Wanderlust demo seeder is retired. Create NIVASA properties through the application.");
  process.exitCode = 1;
}
