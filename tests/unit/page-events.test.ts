import assert from "node:assert/strict";
import { test } from "node:test";
import { redactUrl } from "../../src/core/model.ts";
import { cleanPageEvents, describePageEvent, isLocalHost, renderPageEvents, type PageEvent } from "../../src/core/page-events.ts";

const request = (url: string, over: object = {}) => ({ kind: "request", method: "POST", url, status: 500, ms: 312, ...over });
const log = (text: string) => ({ kind: "console", text });
const clean = (raw: object) => cleanPageEvents([raw])[0];
const textOf = (raw: string) => (clean(log(raw)) as { text: string } | undefined)?.text ?? "";
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "c2lnbmF0dXJl"].join(".");

test("headers, bodies and unknown fields never go through", () => {
  const extra = { headers: { authorization: "h-secret" }, body: "b-secret", response: { headers: "h-secret", body: "b-secret" }, stack: "x" };
  const events = cleanPageEvents([request("http://localhost/api", extra), { ...log("boom"), ...extra }]);
  assert.deepEqual(events, [
    { kind: "request", method: "POST", url: "http://localhost/api", status: 500, ms: 312 },
    { kind: "console", text: "boom" },
  ]);
});

test("a parameter named like a secret is masked in an address, a message and a stack", () => {
  for (const name of ["token", "key", "api_key", "password", "code", "session", "user[token]"]) {
    for (const value of ["s3cr3t", "abc", "s3cr3t!%20x"]) {
      const address = `http://localhost:3000/cb?a=1&${name}=${value}&b=2`;
      const url = (clean(request(address)) as { url: string }).url;
      assert.ok(!url.includes(value) && url.includes("a=1") && url.includes("b=2"), url);
      for (const text of [
        `GET ${address} failed`,
        `Failed to load "${address}".`,
        `Error: x\n    at load (${address}:48:21)`,
        `redirect to /cb?${name}=${value}`,
        `#${name}=${value}`,
        `login failed: a=1&${name}=${value}`,
      ]) assert.ok(!textOf(text).includes(value), textOf(text));
    }
  }
});

test("quotes and brackets around or inside a secret parameter do not let it out", () => {
  for (const name of ["code", "key", "password", "token", "%63ode"]) {
    for (const value of ["'demo'", '"demo"', "`demo`", "de'demo", "'de'demo'", "'x',demo'", "<demo>", "(demo)", "'a demo'", '"a \'b demo"']) {
      for (const text of [`GET /cb?${name}=${value} failed`, `Error: x\n    at f (http://a.test/cb?a=1&${name}=${value}:4:2)`, `{"url":"/cb?${name}=${value}","n":1}`]) {
        const once = textOf(text);
        assert.ok(!once.includes("demo"), `${text} -> ${once}`);
        assert.equal(textOf(once), once);
      }
    }
  }
  // A quote behind a backslash is part of the value; in a JSON text, those around it are behind one too.
  for (const value of ['"ab\\" demo"', "'ab\\' demo'", '"a\\"b\\" demo"', '\\"ab demo\\"', '\\"ab\\\\\\" demo\\"', '"ab demo\\"']) {
    for (const text of [`GET /cb?code=${value}`, `Error: x\n    at f (http://a.test/cb?a=1&token=${value}:4:2)`]) {
      const once = textOf(text);
      assert.ok(!once.includes("demo"), `${text} -> ${once}`);
      assert.equal(textOf(once), once);
    }
  }
  assert.ok(!textOf("/login?next=%2Fcb%3Fcode%3D'demo'").includes("demo"));
  assert.equal(textOf(`import "/a?x='1'" failed, 'b'`), `import "/a?x='1'" failed, 'b'`);
});

test("a secret parameter is masked behind any separator or encoding, and so are a password and a one-time link", () => {
  const secret = "Zq9xW98765432109876";
  for (const address of [
    `https://e.test/p?a=1;token=${secret}`,
    `https://e.test/p;jsessionid=${secret}`,
    `https://e.test/?d=x%3D1%26code%3D${secret}`,
    `https://e.test/?next=%252Fcb%253Fcode%253D${secret}`,
    `https://e.test/reset/${secret}`,
    `https://u:pa'${secret}@e.test/x`,
  ]) {
    const { url } = clean(request(address)) as { url: string };
    assert.ok(!url.includes(secret), url);
    assert.equal((clean(request(url)) as { url: string }).url, url);
    for (const text of [`${address} failed`, `at f (${address}:12:3)`, `see ${address}.`]) {
      const once = textOf(text);
      assert.ok(!once.includes(secret), `${text} -> ${once}`);
      assert.equal(textOf(once), once);
    }
  }
  for (const text of [`next=%2Fcb%3Fcode%3D${secret}`, `https%3A%2F%2Fe.test%2F%3Ftoken%3D${secret}`, `"/p?a=1\\u0026code=${secret}"`, `//u:${secret}@e.test/`]) {
    assert.ok(!textOf(text).includes(secret), textOf(text));
  }
});

test("an encoded name, a \";\" and a value with spaces do not let a secret parameter out, even cleaned twice", () => {
  const names = ["%63ode", "%2563ode", "user%5Btoken%5D", "user%255Btoken%255D", "pin", "PIN", "user_pin", "userPin", "userPIN", "USER_PIN", "pin_number", "credential", "webauthn_credentials"];
  for (const name of names) {
    for (const query of [`?${name}=demo`, `?a=1;${name}=demo`, `?x=1&y=2;${name}=demo;z=3`, `?next=${encodeURIComponent(`/cb?a=1;${name}=demo`)}`, `?next=${encodeURIComponent(encodeURIComponent(`/cb?a=1;${name}=demo`))}`]) {
      const once = (clean(request(`https://e.test/cb${query}`)) as { url: string }).url;
      assert.ok(!once.includes("demo"), `${query} -> ${once}`);
      assert.equal((clean(request(once)) as { url: string }).url, once);
      for (const text of [`GET /cb${query} failed`, `Error: x\n    at save (https://e.test/cb${query}:48:21)`, `see "https://e.test/cb${query}".`]) {
        const masked = textOf(text);
        assert.ok(!masked.includes("demo"), `${text} -> ${masked}`);
        assert.equal(textOf(masked), masked);
      }
    }
    for (const value of ['"abc demo"', "'abc demo'", "`abc demo`", '"a b demo"']) {
      for (const mark of ["?", "?a=1;", "?a=1&", "#", "?a=1%3B", "?a=1\\u0026"]) {
        const text = `GET /cb${mark}${name}=${value} failed`;
        const masked = textOf(text);
        assert.ok(!masked.includes("demo") && masked.endsWith(" failed"), `${text} -> ${masked}`);
        assert.equal(textOf(masked), masked);
      }
    }
  }
});

test("an encoded \"&\" inside the value of a secret parameter is part of it, at each level of encoding", () => {
  for (const name of ["password", "code", "userPIN"]) {
    for (const value of ["ab%26demo", "%26demo", "ab%2526demo", "ab%26x%3Ddemo"]) {
      const inner = `/cb?a=1;${name}=${value}`;
      for (const query of [`?${name}=${value}`, `?a=1;${name}=${value}`, `?a=1;${name}=${value}&keep=1`, `?next=${encodeURIComponent(inner)}&keep=1`, `?next=${encodeURIComponent(encodeURIComponent(inner))}&keep=1`, `#a=1;${name}=${value}`]) {
        const address = `https://e.test/cb${query}`;
        for (const mask of [redactUrl, (raw: string) => (clean(request(raw)) as { url: string }).url, (raw: string) => textOf(`GET ${raw} failed`), (raw: string) => textOf(`Error: x\n    at save (${raw}:48:21)`)]) {
          const once = mask(address);
          assert.ok(!once.includes("demo"), `${address} -> ${once}`);
          assert.equal(once.includes("keep=1"), query.includes("keep=1"), `${address} -> ${once}`);
          const twice = mask(once.replace(/^GET | failed$|^Error: x\n    at save \(|:48:21\)$/g, ""));
          assert.ok(!twice.includes("demo"), `${address} -> ${once} -> ${twice}`);
          assert.equal(twice, once);
        }
      }
    }
  }
  // Encoded once, the pairs of an inner query end at a "&" encoded once: the next one stays readable.
  assert.match(redactUrl("https://e.test/?d=x%3D1%26code%3Ddemo%26keep%3D1"), /keep%3D1$/);
  assert.match(textOf("GET /p?d=x%3D1%26code%3Ddemo%26keep%3D1 failed"), /^(?!.*demo).*keep%3D1 failed$/);
});

test("pin is a secret only as a word of its own", () => {
  // The page address of every note follows the same rule.
  for (const query of ["?pin=demo", "?a=1;credential=demo", "?a=1;%63ode=demo", "#x=1;userPin=demo"]) assert.ok(!redactUrl(`https://e.test/cb${query}`).includes("demo"), query);
  for (const name of ["shipping", "SHIPPING", "spinner", "pinned", "opinion", "OPINION", "mapping", "Pinterest"]) {
    const address = `https://e.test/cb?${name}=demo`;
    assert.equal((clean(request(address)) as { url: string }).url, address);
    assert.equal(textOf(`GET /cb?a=1;${name}=demo failed`), `GET /cb?a=1;${name}=demo failed`);
  }
});

test("half a surrogate pair costs neither the event nor the others", () => {
  const events = cleanPageEvents([log("before"), log("/a?x=\ud800?code=demo"), log("\udc00 /a?x=\ud83d\ude00?code=demo"), log("after")]) as { text: string }[];
  assert.equal(events.length, 4);
  assert.ok(!events.some(({ text }) => text.includes("demo")));
  assert.deepEqual([events[0]!.text, events[3]!.text], ["before", "after"]);
});

test("other secrets of a text are masked, the rest keeps its spelling", () => {
  assert.equal(textOf(`Bad token ${JWT}, retry`), "Bad token [masqué], retry");
  assert.equal(textOf('{"password":"hunter2-x","n":2}'), '{"password":"[masqué]","n":2}');
  assert.equal(textOf("Authorization: Bearer abcdef123456"), "Authorization: Bearer [masqué]");
  assert.equal(textOf('{"password":"a b","n":"c"}'), '{"password":"[masqué]","n":"c"}');
  assert.equal(textOf(`Unexpected token: "}" in 'a'`), `Unexpected token: "}" in 'a'`);
  assert.equal(textOf("Bearer authentication failed"), "Bearer authentication failed");
  assert.equal(textOf("cannot reach https://ada:hunter2@db.test:8080: timeout"), "cannot reach https://db.test:8080: timeout");
  assert.equal((clean(request("https://ada:hunter2@db.test/x")) as { url: string }).url, "https://db.test/x");
  assert.ok(!textOf("to\u0000ken=/cb?to\u202eken=s3cr3t").includes("s3cr3t"), "a control character does not hide the name");
  const stack = "TypeError: Cannot read properties of undefined (reading 'id')\n    at saveProfile (http://localhost:5173/src/pages/Profile.tsx?t=17:48:21)";
  assert.equal(textOf(stack), stack);
});

test("a secret across a cut is masked or dropped, never cut in two", () => {
  for (const limit of [1000, 10_000]) {
    for (let before = limit - 90; before <= limit + 5; before++) {
      for (const secret of [JWT, "http://a.test/cb?code=s3cr3tValue42s3cr3tValue42"]) {
        const text = textOf(`${"ab ".repeat(before).slice(0, before - 1)} ${secret} end`);
        assert.ok(text.length <= 1000);
        assert.ok(!text.includes("eyJ") && !text.includes("s3cr"), text.slice(-80));
      }
    }
  }
  // The masking makes the start shorter: what was cut at the first limit must not come back.
  const long = `${`/a?token=${"x".repeat(400)} `.repeat(24)}${JWT}${JWT}`;
  assert.ok(!textOf(`${long} ${"y".repeat(500)}`).includes("eyJ"));
  assert.equal(textOf("x".repeat(20_000)), "…", "one endless word may be a secret");
});

test("the last 50 events are kept, and the oldest leave when the whole is too long", () => {
  const many = Array.from({ length: 60 }, (_, i) => log(`error ${i}`));
  assert.deepEqual(cleanPageEvents(many), many.slice(10));
  // Many short lines: the indentation counts too.
  for (const text of ["word ".repeat(400), "a\n".repeat(400)]) {
    const events = cleanPageEvents(Array.from({ length: 50 }, (_, i) => log(`${i} ${text}`)));
    assert.ok(events.length > 5 && events.length < 50);
    assert.match((events.at(-1) as { text: string }).text, /^49 /);
    assert.ok(renderPageEvents(events, "http://localhost/").length < 25_000);
  }
});

test("control and direction characters leave, line breaks stay", () => {
  assert.equal(textOf("a\u202eb\u0007\r\n\tat c\u2028\n\n"), "ab\n at c");
});

test("malformed events are dropped, a bad status or duration is not kept", () => {
  assert.deepEqual(cleanPageEvents("x"), []);
  assert.deepEqual(cleanPageEvents([null, 3, {}, log(""), { kind: "console", text: 4 }, request("/relative"), request("file:///etc/x"), request("data:text/plain,x"), request("http://a.test/", { method: "GET /x\n" })]), []);
  assert.deepEqual(clean(request("http://a.test/", { method: "get", status: "500", ms: -1 })), { kind: "request", method: "GET", url: "http://a.test/", status: null, ms: 0 });
  const long = clean(request(`http://a.test/graphql?query=${"q".repeat(20_000)}`)) as { url: string };
  assert.equal(long.url, "http://a.test/graphql");
});

test("a sign escaped as in JSON, a nested JSON text or an invisible character does not let a secret out", () => {
  const r = String.raw;
  for (const text of [
    r`GET /cb?code\u003ddemo42 failed`, r`{"url":"https://e.test/cb?token\u003ddemo42\u0026a\u003d1"}`, r`{"url":"/cb?a=1\u0026code\u003Ddemo42"}`, r`/cb\u003fcode=demo42`, r`/cb?a=1\u003bpin=demo42`,
    r`{"m":"{\"u\":\"/cb?code\\u003ddemo42\"}"}`, r`/cb?a=1\x26code\x3ddemo42`, r`/cb?code=\u0022ab demo42\u0022`, r`/cb?code=\u0027ab demo42\u0027`,
    r`{"config":{"data":"{\"password\":\"demo42-x\"}"}}`, "/cb?to\u200bken=demo42", "/cb?co\u00adde=demo42", "/cb?p\u{e0061}in=demo42", "/cb?to\ufe0fken=demo42",
    // An escaped sign inside the value is part of it.
    ...["26", "3b", "22", "27", "3d"].flatMap((code) => [r`{"password":"hunter2\u00${code}demo42"}`, r`{"password":"ab\u00${code}demo42xx"}`, r`{"token":"hunter2\x${code}demo42"}`, r`password=hunter2\u00${code}demo42`]),
    r`/cb?code='ab\u0027 demo42'`, r`/cb?code="ab\u0022 demo42"`, r`/cb?password=\u0022hunter22 demo42\u0022`, r`{"token":"ab\"demo42x"}`,
    // In JSON, a value ends at its quote: a space, a "&" or a few characters change nothing.
    r`{"password":"a demo42"}`, r`{"n":1,"db_password" : "hunter2&demo42;demo"}`, r`{"password":"demo"}`, r`{"data":"{\"password\":\"a \\\"demo\\\" b\"}"}`,
  ]) {
    const once = textOf(text);
    assert.ok(once && !once.includes("demo"), `${text} -> ${once}`);
    assert.equal(textOf(once), once);
  }
  assert.equal(textOf("a\u200b\u{e0068}\u{e0069}b"), "ab", "Claude reads what the person sees");
  assert.equal(textOf(String.raw`C:\users\x3 \u0041 {"a":"\u003cb\u003e"}`), String.raw`C:\users\x3 \u0041 {"a":"\u003cb\u003e"}`);
});

test("an address whose site no longer reads once masked leaves alone, without the other events", () => {
  for (const url of ["http://a;pin=1/", "http://a&token=abc.test/", "http://a.test&code=1/x"]) assert.deepEqual(cleanPageEvents([log("before"), request(url), log("after")]), [log("before"), log("after")], url);
});

test("the text for Claude has two lists, and a message cannot imitate another line of them", () => {
  const events = cleanPageEvents([
    log("TypeError: Cannot read properties of undefined (reading 'id')\n    at saveProfile (src/pages/Profile.tsx:48:21)"),
    request("http://localhost:3000/api/profile"),
    log("oops\nNetwork (9)\nGET /fake → 500 (1 ms)"),
    request("https://api.test/x", { method: "GET", status: null }),
  ]);
  assert.equal(
    renderPageEvents(events, "http://localhost:3000/profile"),
    [
      "Console (2)",
      "  TypeError: Cannot read properties of undefined (reading 'id')",
      "      at saveProfile (src/pages/Profile.tsx:48:21)",
      "  oops",
      "      Network (9)",
      "      GET /fake → 500 (1 ms)",
      "",
      "Network (2)",
      "  POST /api/profile → 500 (312 ms)",
      "  GET https://api.test/x → failed (312 ms)",
    ].join("\n"),
  );
  assert.equal(describePageEvent(events[3] as PageEvent, undefined, "échec"), "GET https://api.test/x → échec (312 ms)");
});

test("isLocalHost: this computer only, not a site that borrows the name", () => {
  for (const host of ["localhost", "app.localhost", "127.0.0.1", "[::1]"]) assert.equal(isLocalHost(host), true, host);
  for (const host of ["localhost.evil.test", "notlocalhost", "127.0.0.1.nip.io", "192.168.1.5", "site.test", ""]) assert.equal(isLocalHost(host), false, host);
});
