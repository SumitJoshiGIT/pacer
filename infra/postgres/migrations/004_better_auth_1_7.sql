-- Better Auth 1.7 records each signing key's algorithm and curve, and refuses
-- requests with SCHEMA_MISMATCH if these columns are absent.
ALTER TABLE jwks
  ADD COLUMN alg TEXT,
  ADD COLUMN crv TEXT;
