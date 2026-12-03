# Call screenshot evidence storage (PRIVATE)

This directory is **not** served statically. Files are written here by the backend
with randomised, family-namespaced keys (e.g. `evidence/1/a1b2c3.png`).

Access rules:
- Only via `GET /api/v1/evidence/:id/url` which returns a short-lived signed URL (5 min).
- The content endpoint verifies the HMAC token and the caller's family membership.
- Never commit files from this folder (see backend/.gitignore).
