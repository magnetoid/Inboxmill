// Test environment. Values are for local tests only.
process.env.DATABASE_URL ??= "postgres://localhost:5432/inboxmill_test";
process.env.APP_URL ??= "http://localhost:3999";
process.env.APP_SECRET ??= "test-secret-test-secret-test-secret-0123456789";
