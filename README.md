# NIHAYA

Full-stack NIHAYA Storefront (Customer Website), Admin Dashboard, and Shared Backend API + SQLite Database.

## Structure

```
NIHAYA/
├── backend/                # Shared Node.js REST API + SQLite database
│   ├── server.js           # HTTP server (API + uploads + static admin/customer)
│   ├── db.js               # SQLite schema & helpers (node:sqlite)
│   ├── .env.example        # Environment configuration template
│   ├── .env                # Local secrets & admin bootstrap (gitignored)
│   ├── data/nihaya.db      # Shared SQLite database (gitignored)
│   └── uploads/            # Uploaded product, category & profile images (gitignored)
├── admin/                  # Admin Dashboard (HTML/CSS/JS)
├── customer/               # Customer Website (HTML/CSS/JS)
├── .gitignore
└── README.md
```

## Run Locally

1. Copy `backend/.env.example` to `backend/.env` and set your admin credentials (already created locally and gitignored).
2. Start the shared backend server (requires Node.js 22.5+):

```bash
node backend/server.js
```

3. Open either portal in your browser:
   - **Customer Website:** `http://localhost:5000/customer/`
   - **Admin Dashboard:** `http://localhost:5000/admin/`
   - **Shared REST API:** `http://localhost:5000/api`
