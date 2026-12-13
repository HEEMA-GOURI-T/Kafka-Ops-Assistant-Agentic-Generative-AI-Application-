// Toolshed backend in Java 17+. No libraries: uses only the JDK.
// Run:  java Server.java      (then open http://localhost:3000)
import com.sun.net.httpserver.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.time.Instant;
import java.util.*;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

@SuppressWarnings("unchecked")
public class Server {
    static final int PORT = Integer.parseInt(System.getenv().getOrDefault("PORT", "3000"));
    static final Path DB_FILE = Path.of(System.getenv().getOrDefault("DB_FILE", "data.json"));
    static final Path PUBLIC = Path.of("public").toAbsolutePath().normalize();
    static final List<String> CATEGORIES = List.of("Hand tools", "Power tools", "Garden", "Kitchen", "Ladders & access", "Camping", "Other");
    static final Object LOCK = new Object();
    static final SecureRandom RNG = new SecureRandom();
    static final Map<String, Deque<Long>> hits = new HashMap<>();
    static Map<String, Object> db;

    static class HttpError extends RuntimeException {
        final int code;
        HttpError(int code, String msg) { super(msg); this.code = code; }
    }
    static HttpError bad(String m) { return new HttpError(400, m); }

    // ---------- tiny JSON reader/writer ----------
    static class Json {
        final String s; int i;
        Json(String s) { this.s = s; }
        static Object parse(String s) { Json j = new Json(s); Object v = j.val(); j.ws(); if (j.i != s.length()) throw new RuntimeException("trailing"); return v; }
        void ws() { while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++; }
        void expect(char c) { ws(); if (s.charAt(i) != c) throw new RuntimeException("expected " + c); i++; }
        Object val() {
            ws(); char c = s.charAt(i);
            if (c == '{') {
                i++; Map<String, Object> m = new LinkedHashMap<>(); ws();
                if (s.charAt(i) == '}') { i++; return m; }
                while (true) { ws(); String k = str(); expect(':'); m.put(k, val()); ws();
                    if (s.charAt(i) == ',') { i++; continue; } expect('}'); return m; }
            }
            if (c == '[') {
                i++; List<Object> l = new ArrayList<>(); ws();
                if (s.charAt(i) == ']') { i++; return l; }
                while (true) { l.add(val()); ws(); if (s.charAt(i) == ',') { i++; continue; } expect(']'); return l; }
            }
            if (c == '"') return str();
            if (s.startsWith("true", i)) { i += 4; return true; }
            if (s.startsWith("false", i)) { i += 5; return false; }
            if (s.startsWith("null", i)) { i += 4; return null; }
            int st = i; while (i < s.length() && "+-0123456789.eE".indexOf(s.charAt(i)) >= 0) i++;
            String n = s.substring(st, i);
            return n.matches("-?\\d+") ? (Object) Long.parseLong(n) : (Object) Double.parseDouble(n);
        }
        String str() {
            expect('"'); StringBuilder b = new StringBuilder();
            while (true) {
                char c = s.charAt(i++);
                if (c == '"') break;
                if (c != '\\') { b.append(c); continue; }
                char e = s.charAt(i++);
                switch (e) {
                    case 'n' -> b.append('\n'); case 't' -> b.append('\t'); case 'r' -> b.append('\r');
                    case 'b' -> b.append('\b'); case 'f' -> b.append('\f');
                    case 'u' -> { b.append((char) Integer.parseInt(s.substring(i, i + 4), 16)); i += 4; }
                    default -> b.append(e);
                }
            }
            return b.toString();
        }
        static String write(Object o) { StringBuilder b = new StringBuilder(); w(o, b); return b.toString(); }
        static void w(Object o, StringBuilder b) {
            if (o == null) b.append("null");
            else if (o instanceof Map<?, ?> m) {
                b.append('{'); boolean first = true;
                for (var e : m.entrySet()) { if (!first) b.append(','); first = false; q(e.getKey().toString(), b); b.append(':'); w(e.getValue(), b); }
                b.append('}');
            } else if (o instanceof Collection<?> l) {
                b.append('['); boolean first = true;
                for (var x : l) { if (!first) b.append(','); first = false; w(x, b); }
                b.append(']');
            } else if (o instanceof String str) q(str, b);
            else b.append(o);
        }
        static void q(String s, StringBuilder b) {
            b.append('"');
            for (char c : s.toCharArray()) {
                switch (c) {
                    case '"' -> b.append("\\\""); case '\\' -> b.append("\\\\");
                    case '\n' -> b.append("\\n"); case '\r' -> b.append("\\r"); case '\t' -> b.append("\\t");
                    default -> { if (c < 0x20) b.append(String.format("\\u%04x", (int) c)); else b.append(c); }
                }
            }
            b.append('"');
        }
    }

    // ---------- helpers ----------
    static Map<String, Object> obj(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]);
        return m;
    }
    static List<Map<String, Object>> L(String k) { return (List<Map<String, Object>>) db.get(k); }
    static Map<String, Map<String, Object>> sessions() { return (Map<String, Map<String, Object>>) db.get("sessions"); }
    static String str(Map<String, Object> m, String k) { return (String) m.get(k); }
    static String clean(Object o, int n) { String s = o == null ? "" : o.toString().trim(); return s.length() > n ? s.substring(0, n) : s; }
    static int clampInt(Object o, int def, int lo, int hi) {
        int v = def;
        try { if (o instanceof Number n) v = n.intValue(); else if (o != null) v = Integer.parseInt(o.toString().trim()); } catch (NumberFormatException ignored) {}
        return Math.max(lo, Math.min(hi, v));
    }
    static String rand(int n) { byte[] b = new byte[n]; RNG.nextBytes(b); return HexFormat.of().formatHex(b); }
    static String now() { return Instant.now().toString(); }
    static Map<String, Object> find(List<Map<String, Object>> l, Object id) {
        return l.stream().filter(x -> x.get("id").equals(id)).findFirst().orElse(null);
    }
    static void save() {
        try { Path tmp = Path.of(DB_FILE + ".tmp"); Files.writeString(tmp, Json.write(db));
            Files.move(tmp, DB_FILE, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) { throw new UncheckedIOException(e); }
    }
    static String hash(String pw, String salt) {
        try {
            var f = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
            byte[] h = f.generateSecret(new PBEKeySpec(pw.toCharArray(), HexFormat.of().parseHex(salt), 120_000, 256)).getEncoded();
            return salt + ":" + HexFormat.of().formatHex(h);
        } catch (GeneralSecurityException e) { throw new RuntimeException(e); }
    }
    static boolean verify(String pw, String stored) {
        return MessageDigest.isEqual(hash(pw, stored.split(":")[0]).getBytes(), stored.getBytes());
    }
    static void limit(HttpExchange ex) {
        String ip = ex.getRemoteAddress().getAddress().getHostAddress(); long t = System.currentTimeMillis();
        Deque<Long> d = hits.computeIfAbsent(ip, k -> new ArrayDeque<>());
        while (!d.isEmpty() && t - d.peekFirst() > 60_000) d.pollFirst();
        d.addLast(t);
        if (d.size() > 20) throw new HttpError(429, "Too many attempts. Wait a minute.");
    }
    static String token(HttpExchange ex) { return Optional.ofNullable(ex.getRequestHeaders().getFirst("Authorization")).orElse("").replace("Bearer ", ""); }
    static Map<String, Object> auth(HttpExchange ex) {
        var s = sessions().get(token(ex));
        if (s == null || (Long) s.get("expires") < System.currentTimeMillis()) return null;
        return find(L("users"), s.get("userId"));
    }
    static Map<String, Object> needUser(HttpExchange ex) {
        var u = auth(ex); if (u == null) throw new HttpError(401, "Please sign in."); return u;
    }
    static String startSession(Map<String, Object> u) {
        String t = rand(24);
        sessions().put(t, obj("userId", u.get("id"), "expires", System.currentTimeMillis() + 14L * 86_400_000));
        save(); return t;
    }
    static Map<String, Object> pub(Map<String, Object> u) { return u == null ? null : obj("id", u.get("id"), "name", u.get("name"), "area", u.get("area")); }
    static Map<String, Object> itemView(Map<String, Object> i) { var m = new LinkedHashMap<>(i); m.put("owner", pub(find(L("users"), i.get("ownerId")))); return m; }
    static Map<String, Object> reqView(Map<String, Object> r) {
        var m = new LinkedHashMap<>(r);
        m.put("item", find(L("items"), r.get("itemId")));
        m.put("borrower", pub(find(L("users"), r.get("borrowerId"))));
        m.put("owner", pub(find(L("users"), r.get("ownerId"))));
        return m;
    }
    static Map<String, String> query(String raw) {
        Map<String, String> q = new HashMap<>();
        if (raw == null) return q;
        for (String kv : raw.split("&")) { String[] p = kv.split("=", 2); if (p[0].isEmpty()) continue;
            q.put(URLDecoder.decode(p[0], StandardCharsets.UTF_8), p.length > 1 ? URLDecoder.decode(p[1], StandardCharsets.UTF_8) : ""); }
        return q;
    }

    // ---------- routes ----------
    static Object route(HttpExchange ex, String path, Map<String, Object> b) {
        String m = ex.getRequestMethod();
        String[] p = path.substring(5).split("/");
        String key = m + " /" + p[0];
        switch (key) {
            case "POST /register": return register(ex, b);
            case "POST /login": return login(ex, b);
            case "POST /logout": sessions().remove(token(ex)); save(); return obj("ok", true);
            case "GET /me": return obj("user", pub(auth(ex)), "categories", CATEGORIES);
            case "GET /items": if (p.length == 1) return listItems(query(ex.getRequestURI().getRawQuery())); break;
            case "POST /items":
                if (p.length == 1) return addItem(ex, b);
                if (p.length == 3 && p[2].equals("request")) return requestItem(ex, p[1], b);
                break;
            case "DELETE /items": if (p.length == 2) return deleteItem(ex, p[1]); break;
            case "GET /requests": if (p.length == 1) return myRequests(ex); break;
            case "POST /requests": if (p.length == 3) return act(ex, p[1], p[2]); break;
        }
        throw new HttpError(404, "Not found.");
    }

    static Object register(HttpExchange ex, Map<String, Object> b) {
        limit(ex);
        String name = clean(b.get("name"), 60), email = clean(b.get("email"), 120).toLowerCase(),
               area = clean(b.get("area"), 60), pw = b.get("password") instanceof String s ? s : "";
        if (name.isEmpty() || area.isEmpty()) throw bad("Name and neighbourhood are required.");
        if (!email.matches("\\S+@\\S+\\.\\S+")) throw bad("Enter a valid email address.");
        if (pw.length() < 8) throw bad("Password must be at least 8 characters.");
        if (L("users").stream().anyMatch(u -> email.equals(u.get("email")))) throw bad("That email is already registered.");
        var u = obj("id", rand(6), "name", name, "email", email, "area", area, "pass", hash(pw, rand(16)), "joined", now());
        L("users").add(u);
        return obj("token", startSession(u), "user", pub(u));
    }
    static Object login(HttpExchange ex, Map<String, Object> b) {
        limit(ex);
        String email = clean(b.get("email"), 120).toLowerCase(), pw = b.get("password") instanceof String s ? s : "";
        var u = L("users").stream().filter(x -> email.equals(x.get("email"))).findFirst().orElse(null);
        if (u == null || !verify(pw, str(u, "pass"))) throw new HttpError(401, "Email or password is wrong.");
        return obj("token", startSession(u), "user", pub(u));
    }
    static Object listItems(Map<String, String> q) {
        String s = q.getOrDefault("q", "").toLowerCase(), cat = q.getOrDefault("category", "");
        return L("items").stream()
            .filter(i -> cat.isEmpty() || cat.equals(i.get("category")))
            .filter(i -> s.isEmpty() || (i.get("title") + " " + i.get("description")).toLowerCase().contains(s))
            .sorted((a, c) -> str(c, "created").compareTo(str(a, "created")))
            .map(Server::itemView).toList();
    }
    static Object addItem(HttpExchange ex, Map<String, Object> b) {
        var u = needUser(ex);
        String title = clean(b.get("title"), 80), desc = clean(b.get("description"), 500), cond = clean(b.get("condition"), 30);
        if (title.isEmpty()) throw bad("Give the item a name.");
        if (!CATEGORIES.contains(b.get("category"))) throw bad("Pick a category.");
        var item = obj("id", rand(6), "ownerId", u.get("id"), "title", title, "description", desc, "category", b.get("category"),
            "condition", cond.isEmpty() ? "Good" : cond, "maxDays", clampInt(b.get("maxDays"), 3, 1, 30), "status", "available", "created", now());
        L("items").add(item); save(); return itemView(item);
    }
    static Object deleteItem(HttpExchange ex, String id) {
        var u = needUser(ex); var i = find(L("items"), id);
        if (i == null) throw new HttpError(404, "Item not found.");
        if (!i.get("ownerId").equals(u.get("id"))) throw new HttpError(403, "Only the owner can remove this.");
        if ("lent".equals(i.get("status"))) throw bad("This item is out on loan. Mark it returned first.");
        L("items").remove(i); L("requests").removeIf(r -> id.equals(r.get("itemId"))); save();
        return obj("ok", true);
    }
    static Object requestItem(HttpExchange ex, String id, Map<String, Object> b) {
        var u = needUser(ex); var i = find(L("items"), id);
        if (i == null) throw new HttpError(404, "Item not found.");
        if (i.get("ownerId").equals(u.get("id"))) throw bad("You can’t borrow your own item.");
        if (!"available".equals(i.get("status"))) throw bad("This item is on loan right now.");
        if (L("requests").stream().anyMatch(r -> id.equals(r.get("itemId")) && u.get("id").equals(r.get("borrowerId")) && "pending".equals(r.get("status"))))
            throw bad("You already have a pending request for this item.");
        var r = obj("id", rand(6), "itemId", id, "ownerId", i.get("ownerId"), "borrowerId", u.get("id"),
            "days", clampInt(b.get("days"), 1, 1, ((Number) i.get("maxDays")).intValue()), "message", clean(b.get("message"), 300),
            "status", "pending", "created", now());
        L("requests").add(r); save(); return reqView(r);
    }
    static Object myRequests(HttpExchange ex) {
        var u = needUser(ex);
        var mine = L("requests").stream().filter(r -> u.get("id").equals(r.get("ownerId")) || u.get("id").equals(r.get("borrowerId")))
            .sorted((a, c) -> str(c, "created").compareTo(str(a, "created"))).map(Server::reqView).toList();
        return obj("incoming", mine.stream().filter(r -> u.get("id").equals(r.get("ownerId"))).toList(),
                   "outgoing", mine.stream().filter(r -> u.get("id").equals(r.get("borrowerId"))).toList());
    }
    static Object act(HttpExchange ex, String id, String a) {
        var u = needUser(ex); var r = find(L("requests"), id);
        if (r == null) throw new HttpError(404, "Request not found.");
        var item = find(L("items"), r.get("itemId"));
        boolean owner = u.get("id").equals(r.get("ownerId")), borrower = u.get("id").equals(r.get("borrowerId"));
        String st = str(r, "status");
        if (a.equals("approve") && owner && st.equals("pending")) {
            if (!"available".equals(item.get("status"))) throw bad("Item is already on loan.");
            r.put("status", "approved"); r.put("approvedAt", now());
            r.put("dueAt", Instant.now().plusSeconds(((Number) r.get("days")).longValue() * 86_400).toString());
            item.put("status", "lent");
            for (var x : L("requests")) if (x != r && x.get("itemId").equals(item.get("id")) && "pending".equals(x.get("status"))) x.put("status", "declined");
        } else if (a.equals("decline") && owner && st.equals("pending")) r.put("status", "declined");
        else if (a.equals("cancel") && borrower && st.equals("pending")) r.put("status", "cancelled");
        else if (a.equals("returned") && owner && st.equals("approved")) { r.put("status", "returned"); r.put("returnedAt", now()); item.put("status", "available"); }
        else throw bad("That action isn’t possible for this request.");
        save(); return reqView(r);
    }

    // ---------- HTTP plumbing ----------
    static void send(HttpExchange ex, int code, Object data) throws IOException {
        byte[] out = Json.write(data).getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        ex.sendResponseHeaders(code, out.length);
        try (var os = ex.getResponseBody()) { os.write(out); }
    }
    static void serveStatic(HttpExchange ex, String path) throws IOException {
        Path f = PUBLIC.resolve(path.equals("/") ? "index.html" : path.substring(1)).normalize();
        if (!f.startsWith(PUBLIC) || !Files.isRegularFile(f)) f = PUBLIC.resolve("index.html");
        String n = f.getFileName().toString();
        String type = n.endsWith(".html") ? "text/html" : n.endsWith(".js") ? "text/javascript" : n.endsWith(".css") ? "text/css" : n.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream";
        byte[] bytes = Files.readAllBytes(f);
        ex.getResponseHeaders().set("Content-Type", type + "; charset=utf-8");
        ex.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
        ex.sendResponseHeaders(200, bytes.length);
        try (var os = ex.getResponseBody()) { os.write(bytes); }
    }
    static void handle(HttpExchange ex) throws IOException {
        try {
            String path = ex.getRequestURI().getPath();
            if (!path.startsWith("/api/")) { serveStatic(ex, path); return; }
            String body = new String(ex.getRequestBody().readNBytes(100_001), StandardCharsets.UTF_8);
            if (body.length() > 100_000) throw new HttpError(413, "Request too large.");
            Map<String, Object> b = new HashMap<>();
            if (!body.isBlank()) {
                try { Object o = Json.parse(body); if (!(o instanceof Map)) throw new RuntimeException(); b = (Map<String, Object>) o; }
                catch (RuntimeException e) { throw bad("Request body must be JSON."); }
            }
            Object out; synchronized (LOCK) { out = route(ex, path, b); }
            send(ex, 200, out);
        } catch (HttpError e) {
            send(ex, e.code, obj("error", e.getMessage()));
        } catch (Exception e) {
            e.printStackTrace(); send(ex, 500, obj("error", "Something went wrong on our side."));
        }
    }

    public static void main(String[] args) throws Exception {
        db = Files.exists(DB_FILE) ? (Map<String, Object>) Json.parse(Files.readString(DB_FILE))
            : obj("users", new ArrayList<>(), "items", new ArrayList<>(), "requests", new ArrayList<>(), "sessions", new HashMap<>());
        var server = HttpServer.create(new InetSocketAddress(PORT), 0);
        server.createContext("/", Server::handle);
        server.setExecutor(java.util.concurrent.Executors.newFixedThreadPool(8));
        server.start();
        System.out.println("Toolshed running at http://localhost:" + PORT);
    }
}
