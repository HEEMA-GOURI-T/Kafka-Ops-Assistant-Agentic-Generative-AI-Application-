# Toolshed

A neighbourhood tool library. People list tools and household items they own; neighbours request to borrow them; owners approve, decline, and mark items returned.

## Run it
Requires Node 18 or newer. No packages to install.

    npm start        # http://localhost:3000
    npm test         # end-to-end API test

Set `PORT` or `DB_FILE` environment variables to change the port or data location.

## Features
- Accounts with scrypt-hashed passwords, 14-day sessions, rate-limited sign-in
- Add, search, filter and remove items; each has a maximum loan length
- Borrow flow: request → approve or decline → mark returned (only the owner can approve or return; only the borrower can cancel)
- Approving one request automatically declines other pending requests for that item
- Dashboard of incoming requests, your own requests, and your items

## Structure
    server.js        REST API + static file server + JSON file storage
    test.js          API integration test
    public/          index.html, style.css, app.js (single-page frontend)

## API
    POST /api/register | /api/login | /api/logout     GET /api/me
    GET  /api/items?q=&category=                      POST /api/items      DELETE /api/items/:id
    POST /api/items/:id/request                       GET  /api/requests
    POST /api/requests/:id/(approve|decline|cancel|returned)

## Growing it
The JSON file store suits a single neighbourhood. For many users, swap the `db` object for SQLite or PostgreSQL; all data access is in `server.js`.
