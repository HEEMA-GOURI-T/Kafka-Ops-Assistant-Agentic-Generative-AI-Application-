# Toolshed (Java edition)

A neighbourhood tool library. People list tools and household items; neighbours request to borrow them; owners approve, decline, and mark items returned.

## Run it
Requires **JDK 17 or newer**. No Maven, Gradle or libraries needed.

    java Server.java            # then open http://localhost:3000
    ./test.sh                   # in a second terminal: end-to-end API check

Environment variables: `PORT` (default 3000), `DB_FILE` (default data.json).

## Structure
    Server.java    REST API, static file server, JSON storage, password hashing (PBKDF2)
    public/        single-page frontend (index.html, app.js, style.css)
    test.sh        API test using curl

## API
    POST /api/register | /api/login | /api/logout     GET /api/me
    GET  /api/items?q=&category=                      POST /api/items      DELETE /api/items/:id
    POST /api/items/:id/request                       GET  /api/requests
    POST /api/requests/:id/(approve|decline|cancel|returned)

## Growing it
Data lives in one JSON file, fine for a single neighbourhood. For more users, replace the `db` map with JDBC and SQLite or PostgreSQL.
