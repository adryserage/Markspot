import assert from "node:assert/strict";
import { HOOK_KEY, READ_KEY, grantsFor, installHook, readPageEvents } from "../../extension/src/page-events.ts";
import { EXISTS, READS, readToken } from "../../extension/src/read-grant.ts";
import { test } from "node:test";
import { redactUrl } from "../../src/core/model.ts";
import { BODY_MAX, trustEvents, cleanPageEvents, cleanShownEvents, describePageEvent, isLocalHost, renderPageEvents, withExcerpts, type PageEvent } from "../../src/core/page-events.ts";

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

const excerptOf = (excerpt: unknown, over: object = {}) => (clean(request("http://a.test/api", { status: 422, excerpt, ...over })) as { excerpt?: string }).excerpt;

test("an excerpt stays on the last five failed requests, whole", () => {
  const body = '{"error":"validation","field":"email","message":"already used"}';
  assert.equal(excerptOf(body), body);
  for (const status of [200, 302, 399, null]) assert.equal(excerptOf(body, { status }), undefined, String(status));
  assert.equal(excerptOf(body, { status: 400 }), body);
  for (const bad of ["", " \n\t", 4, null, { a: 1 }]) assert.equal(excerptOf(bad), undefined);
  assert.ok(!("excerpt" in clean(request("http://a.test/"))!), "no empty field");
  const long = `${"word ".repeat(60_000)}\npassword=hunter22 end`;
  assert.equal(excerptOf(long), long.replace(" \n", "\n").replace("hunter22 end", "[masqué]"), "nothing is cut, and a secret far in the text is masked");
  const events = cleanPageEvents(Array.from({ length: 8 }, (_, i) => request(`http://a.test/${i}`, { excerpt: i === 6 ? "" : `no ${i}` })));
  assert.deepEqual(events.map((event) => (event as { excerpt?: string }).excerpt), [undefined, undefined, undefined, "no 3", "no 4", "no 5", undefined, "no 7"]);
  // The five last ones without any: an older one does not take their place. The other events do not count.
  const older = [request("http://a.test/old", { excerpt: "old" }), ...Array.from({ length: 5 }, () => request("http://a.test/new"))];
  assert.deepEqual(cleanPageEvents(older).map((event) => "excerpt" in event), Array(6).fill(false));
  const between = [older[0]!, ...older.slice(2), log("boom"), request("http://a.test/ok", { status: 200 }), request("http://a.test/cut", { status: null })];
  assert.deepEqual(cleanPageEvents(between).map((event) => "excerpt" in event), [true, ...Array(7).fill(false)]);
  assert.deepEqual(cleanPageEvents([{ ...log("boom"), excerpt: body }]), [log("boom")]);
});

test("the values of the sensitive keys of a response are masked, the rest keeps its spelling", () => {
  const r = String.raw;
  for (const text of [
    r`{"otp":987654}`, r`{"tokens":["demo"]}`, r`{"errors":{"password":["demo short"]},"n":1}`, r`{"session":{"id":"demo","list":["]}",{"a":"demo"}]},"n":1}`, r`{"authorization":"Basic demo"}`,
    r`{"Set-Cookie":["a=demo; Path=/"]}`, r`{"user_credentials":"demo"}`, r`{"pin":987654}`, r`{"userPin":"987654"}`, r`{"passWord":"demo"}`, r`{"mfa":-9.87654e3}`,
    r`{"\u0070assword":"demo"}`, r`{"pass\u200bword":"demo"}`, "{\"pass\u200bword\":\"demo\"}", "{\"o\u0000tp\"\u0000:987654}", "{\n  \"otp\"\n  :\n  987654,\n  \"tokens\": [\n    \"demo\"\n  ]\n}",
    r`{"data":"{\"otp\":987654,\"tokens\":[\"demo\"],\"n\":1}"}`, r`{"a":"{\"b\":\"{\\\"tokens\\\":[\\\"x\\\",\\\"demo\\\"]}\"}"}`, r`{"m":"\u0022otp\u0022: 987654"}`,
    r`{"data":"{\"cookie\":\"a\\u0022b demo\"}"}`, r`{"cookie":"a\\","session":"\\\"demo"}`, r`{"cookie":"a \" demo"}`,
    r`{"x":1,":password":["demo"]}`, r`{"tokens":["a","demo`, r`{"cookie":"a demo`, r`{"otp":987654`, r`{"a":1,"tokens":{"b":["demo"`, r`{'otp': 987654, 'cookie': 'a demo'}`, `{"n":1}\n{"tokens":["demo"]}`,
    `${"[".repeat(30_000)}{"tokens":["demo"]}`,
    `{"message":"Bad key ${JWT}"}`,
    // A quote in the key, white space or signs escaped in a nested text, a value without quotes.
    r`{"password\"field":"demo"}`, r`{"a\"password":["demo"]}`, r`{"d":"{\"password\\\"field\":\"demo\"}"}`,
    ...["\n ", "\r\n\t", " "].flatMap((gap) => [`{"otp"${gap}:${gap}987654}`, `{"tokens":${gap}["demo"]}`, `{"cookie":${gap}"a \\" demo"}`].flatMap((inner) => [JSON.stringify({ data: inner }), JSON.stringify({ data: JSON.stringify({ inner }) }), JSON.stringify({ data: inner }).slice(0, -3), JSON.stringify(inner).slice(1, -1)])),
    r`{"d":"{\"tokens\"\u003a\u005b\"demo\"]}"}`, r`{"d":"{\"d\":\"{\\u0022cookie\\u0022:\\u0022a \\\\\\u0022 demo\\u0022}\"}"}`,
    `{"authorization": Bearer demo}`, `{"authorization": Bearer a, demo}`, `{"password":"ab"demo"}`, `{"otp":12 demo}`, `{"password":null demo}`, r`{"m":"{\"authorization\": Bearer demo}"}`,
    r`{"z":"x token=","session":{"a":"b","c":"demo"}}`, r`{"password=demo":1}`, `5" screen token="demo"`, `5" screen password=demo`,
    // A name without quotes, even with a short value.
    ...["password", "token", "user_password", "OTP", "pin", "API key", "Mot de passe", "Authorization", "Set-Cookie", "user[token]"].flatMap((name) =>
      ["=demo", '="demo"', "='demo'", ": demo", " = demo", ":demo, demo", "=12,demo", ': "a" demo'].flatMap((value) => [name + value, `Bad login\n${name}${value}\nretry`, JSON.stringify({ message: `x ${name}${value}`, n: 1 }), `{${name}${value}}`])),
    `{"token${"x".repeat(500)}":["demo"]}`, r`"cookie"nulltokenhttps://a.test\"@\"\"tokens\":=demo`, `"otp":,${"demo".repeat(500)}`,
    // A character that nobody sees separates two words of a key as a space does, escaped or not.
    ...["\\u0009", "\\u000a", "\\u000d", "\\u200b", "\\u00ad", "\\n", "\u200b", "\u00ad", "\t", "\r", "\u2060"].flatMap((gap) => [`{"otp${gap}field":"demo"}`, `{"user${gap}token":["demo"]}`, JSON.stringify({ data: `{"otp${gap}field":"demo"}` })]),
    // A token whose signs are escaped is one once the JSON is read.
    ...[JWT.replace(".", "\\u002e"), JWT.replace("e", "\\u0065"), JWT.replace("J", "\\u004A")].flatMap((token) => [`{"message":"Bad key ${token}"}`, `["${token}"]`, JSON.stringify({ data: `{"message":"${token}"}` }), `{"message":"Bad key ${token}`]),
    // A slash escaped as JSON allows it, early or late in the token: nothing of it stays, before or after.
    ...[8, 16].flatMap((before) => [`whsec_${"demoabcd".repeat(before / 8)}\\/${"demoabcdefgh".repeat(2)}`]).flatMap((token) => [`{"message":"${token}"}`, `{"message":"Bad key ${token}"}`, `["${token}"]`, JSON.stringify({ data: `{"message":"${token}"}` }), `{"message":"${token}`]),
    // A mask is a clean value only when it ends the value.
    "password=[masqué]demo", "password=[masqué] demo", `{"message":"password=[masqué]demo"}`, `{"password":"[masqué]"demo}`, `{"password":[masqué]demo}`, `{"password":"[masqué]demo"}`, "token=%5Bmasqu%C3%A9%5Ddemo", r`{"d":"{\"otp\":\"[masqué]\"demo}"}`,
  ]) {
    const once = excerptOf(text)!;
    assert.ok(once && !/demo|987654|9\.87|eyJ|c2lnbmF0dXJl/.test(once), `${text.slice(0, 200)} -> ${once}`);
    assert.equal(excerptOf(once), once);
  }
  assert.equal(excerptOf(r`{"id":12345678901234567890, "otp":1234,"session":null,"n":[1.0]}`), r`{"id":12345678901234567890, "otp":"[masqué]","session":null,"n":[1.0]}`);
  assert.equal(excerptOf("password=abc\nfield=email"), "password=[masqué]\nfield=email");
  assert.equal(excerptOf(r`{"data":"{\"otp\":1234,\"n\":1}"}`), r`{"data":"{\"otp\":\"[masqué]\",\"n\":1}"}`);
  for (const same of [r`{"code":"E42","error":"a","message":"b: \"c\"","field":"otp"}`, r`["token",":x"]`, "Bad gateway: 502", "field: email\nreason = taken", "Invalid password"]) assert.equal(excerptOf(same), same);
});

test("a private key, a bearer token and a name behind an escaped character are masked in a response", () => {
  const r = String.raw;
  const line = "demo".repeat(16);
  const begin = "-----BEGIN PRIVATE KEY-----";
  const pems = [
    ...["", "-----END PRIVATE KEY-----"].flatMap((end) => ["\n", "\r\n"].flatMap((gap) => [1, 3].map((lines) => [begin, ...Array<string>(lines).fill(line), "demo/+==", end].filter(Boolean).join(gap)))),
    `${begin}\n${line}`, `${begin}${line}`, `-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,DEAD\n\n${line}\ndemo=`,
  ];
  const bearers = ["demo".repeat(8), "DemodEmo".repeat(2), "demo-demo_demo.demo", "demo/demo+demo/demo=="].flatMap((token) => [`Bearer ${token}`, `bearer\t${token}`, `Bearer\n${token}`]);
  for (const secret of [...pems, ...bearers]) {
    const json = JSON.stringify({ message: `Bad key ${secret}`, n: 1 });
    for (const text of [json, json.replaceAll("/", r`\/`), json.replaceAll(r`\n`, r`\u000a`), JSON.stringify({ data: json }), JSON.stringify([json]), json.slice(0, -8), json.slice(1, -1), `Bad key ${secret}`, JSON.stringify({ message: JSON.stringify(secret).slice(1, -1) })]) {
      const once = excerptOf(text)!;
      assert.ok(once.includes("[masqué]") && !/demo/i.test(once), `${text} -> ${once}`);
      assert.equal(excerptOf(once), once);
    }
  }
  for (const same of ["Bearer authentication failed", '{"error":"Bearer realm missing"}', r`{"path":"a\/b","text":"one\ntwo"}`]) assert.equal(excerptOf(same), same);
  for (const gap of [r`\n`, r`\r`, r`\t`, r`\b`, r`\f`, r`\u0000`, r`\n\t`]) {
    for (const name of [`pass${gap}word`, `to${gap}ken`, `user_${gap}token`, `o${gap}tp`, `${gap}pin`, `pin${gap}`]) {
      for (const text of [`{"${name}":"demo","n":1}`, `{"${name}":["demo"]}`, JSON.stringify({ data: `{"${name}":"demo"}` })]) assert.ok(!excerptOf(text)!.includes("demo"), text);
    }
  }
});

test("an address behind escaped slashes loses its password, its one-time token and its parameters", () => {
  const r = String.raw;
  const texts = ["cannot connect to postgres://app:hunter22@db/main", "https://a.test/reset/hunter22a8f3k2l9d0s7", "see https://a.test/cb?code=hunter22&x=1", "GET //app:hunter22@db/x failed"];
  for (const text of texts) {
    for (const slash of ["/", r`\/`, r`\u002f`, r`\u002F`]) {
      const one = `{"m":"${text.replaceAll("/", slash)}"}`;
      const two = JSON.stringify({ d: one });
      for (const raw of [one, two, JSON.stringify({ d: two }), JSON.stringify([one]), one.slice(0, -2), two.slice(0, -4), `{"m":"x","link":"${text.replaceAll("/", slash)}","n":1}`]) {
        const once = excerptOf(raw)!;
        assert.ok(once && !once.includes("hunter22"), `${raw} -> ${once}`);
        assert.equal(excerptOf(once), once, raw);
      }
    }
  }
  assert.equal(excerptOf(r`{"m":"cannot connect to postgres:\/\/app:hunter22@db\/main"}`), '{"m":"cannot connect to postgres://db/main"}');
  for (const same of [r`{"path":"a\/b","url":"https:\/\/a.test\/docs\/reset","text":"one\ntwo"}`, r`{"d":"{\"url\":\"https:\\\/\\\/a.test\\\/x?page=2\"}"}`]) assert.equal(excerptOf(same), same);
});

test("pass, auth, an access key and a short session name are sensitive keys, the words that hold them are not", () => {
  for (const name of ["pass", "db_pass", "user_pass", "userPass", "DB-PASS", "auth", "smtp_auth", "Auth", "access_key", "accessKey", "access-key", "AWS_ACCESS_KEY_ID", "sid", "connect.sid", "sessid", "PHPSESSID", "SessId"]) {
    for (const text of [`{"${name}":"hunter22"}`, `{"a":1,"${name}":{"user":"bob","x":["hunter22"]},"n":1}`, JSON.stringify({ data: `{"${name}":"hunter22"}` }), `${name}=hunter22`, `Bad login\n${name}: hunter22`]) {
      const once = excerptOf(text)!;
      assert.ok(once && !once.includes("hunter22"), `${text} -> ${once}`);
      assert.equal(excerptOf(once), once, text);
    }
  }
  assert.equal(excerptOf('{"error":"SMTP login failed","config":{"auth":{"user":"bob","pass":"hunter22"}}}'), '{"error":"SMTP login failed","config":{"auth":"[masqué]"}}');
  for (const name of ["passed", "author", "bypass", "authority", "authored_by", "passenger", "compass", "side", "inside", "accessible_keys", "keyboard_access", "keys", "passage"]) {
    for (const same of [`{"${name}":"demo","n":1}`, `${name}=demo`]) assert.equal(excerptOf(same), same);
  }
});

test("a validation error that names a sensitive field beside its value loses the value, in any order of the keys", () => {
  const r = String.raw;
  const orders = (pairs: string[]): string[][] => (pairs.length < 2 ? [pairs] : pairs.flatMap((pair, i) => orders(pairs.filter((_, j) => j !== i)).map((rest) => [pair, ...rest])));
  const pointers = ['"path":"password"', '"param":"user.password"', '"name":"otp"', '"field":"new_password"', '"key":"PHPSESSID"', '"loc":["body","password"]', '"loc":["body","user",0,"pass"]', '"Path":"password"', r`"path":"\u0070assword"`, '"path" : "password"'];
  const values = ['"value":"hunter22"', '"input":"hunter22"', '"value":["hunter22"]', '"input":{"a":"hunter22"}', '"Value": "hunter22"'];
  for (const pointer of pointers) {
    for (const value of values) {
      for (const order of orders([pointer, value, '"msg":"Too short"'])) {
        const one = `{"errors":[{"path":"email","value":"bob@a.test"},{${order.join(",")}}],"n":1}`;
        for (const raw of [one, JSON.stringify({ data: one }), JSON.stringify({ data: JSON.stringify({ data: one }) }), JSON.stringify(JSON.parse(one), null, 2), one.slice(0, -8)]) {
          const once = excerptOf(raw)!;
          assert.ok(once && !once.includes("hunter22") && once.includes("bob@a.test") && once.includes("Too short"), `${raw} -> ${once}`);
          assert.equal(excerptOf(once), once, raw);
        }
      }
    }
  }
  assert.equal(
    excerptOf('{"errors":[{"type":"field","value":"hunter22","msg":"Too short","path":"password","location":"body"}]}'),
    '{"errors":[{"type":"field","value":"[masqué]","msg":"Too short","path":"password","location":"body"}]}',
  );
  assert.equal(
    excerptOf('{"detail":[{"loc":["body","password"],"msg":"String should have at least 12 characters","input":"hunter22"}]}'),
    '{"detail":[{"loc":["body","password"],"msg":"String should have at least 12 characters","input":"[masqué]"}]}',
  );
  // The formats of Spring, class-validator, Symfony, ajv and zod, in both orders of the keys.
  const formats: [string, string, string][] = [
    ['{"errors":[{"objectName":"user",', '"field":"password"|"rejectedValue":"hunter22"', "}]}"],
    ["[{", '"property":"password"|"value":"hunter22"', ',"constraints":{"minLength":"too short"}}]'],
    ['{"violations":[{', '"propertyPath":"password"|"invalidValue":"hunter22"', ',"title":"too short"}]}'],
    ['{"keyword":"minLength",', '"instancePath":"/password"|"data":"hunter22"', "}"],
    ["{", '"field":"password"|"received":"hunter22"', "}"],
    ["{", '"property_path":"user.password"|"rejected_value":["hunter22"]', "}"],
    ["{", '"PropertyPath":"children[password]"|"InvalidValue":{"a":"hunter22"}', "}"],
    // FluentValidation, ajv 6, and any name that ends like one of them, whatever its case and its separators.
    ["[{", '"propertyName":"Password"|"attemptedValue":"hunter22"', ',"errorMessage":"too short"}]'],
    ["[{", '"PropertyName":"Password"|"AttemptedValue":"hunter22"', ',"ErrorMessage":"too short"}]'],
    ['[{"keyword":"minLength",', '"dataPath":".password"|"data":"hunter22"', ',"message":"short"}]'],
    ["{", '"fieldName":"password"|"value":"hunter22"', "}"],
    ["{", '"fieldPath":"user.password"|"attempted_value":"hunter22"', "}"],
    ["{", '"parameterName":"password"|"actualValue":"hunter22"', "}"],
    ["{", '"property_name":"password"|"original-value":"hunter22"', "}"],
    ["{", '"PARAM":"password"|"USER_INPUT":"hunter22"', "}"],
    ["{", '"error-key":"password"|"rawInput":["hunter22"]', "}"],
  ];
  for (const [before, pairs, after] of formats) {
    const [name, sent] = pairs.split("|") as [string, string];
    for (const one of [`${before}${name},${sent}${after}`, `${before}${sent},${name}${after}`]) {
      for (const raw of [one, JSON.stringify({ data: one }), JSON.stringify(JSON.parse(one), null, 2), one.slice(0, -1)]) {
        const once = excerptOf(raw)!;
        assert.ok(once && !once.includes("hunter22") && once.includes("[masqué]"), `${raw} -> ${once}`);
        assert.equal(excerptOf(once), once, raw);
      }
      const other = one.replace(/password/i, "email").replace("/email", "/mail");
      assert.equal(excerptOf(other), other);
    }
  }
  // Valibot: the object of a list that a name points at passes its field on to the list, then to the object around it.
  for (const item of ['"type":"object","input":{"password":"hunter22"},"key":"password","value":"hunter22"', '"value":"hunter22","key":"password","type":"object"']) {
    for (const issue of [`"input":"hunter22","path":[${`{${item}}`}]`, `"path":[{"key":"user","value":{}},{${item}}],"input":"hunter22"`, `"received":"hunter22","path":[{${item}}],"message":"Too short"`]) {
      const one = `{"issues":[{"kind":"validation","input":"bob@a.test","path":[{"key":"email","value":"bob@a.test"}]},{${issue}}]}`;
      for (const raw of [one, JSON.stringify({ data: one }), JSON.stringify(JSON.parse(one), null, 2), one.slice(0, -3)]) {
        const once = excerptOf(raw)!;
        assert.ok(once && !once.includes("hunter22") && once.split("bob@a.test").length === 3, `${raw} -> ${once}`);
        assert.equal(excerptOf(once), once, raw);
      }
    }
  }
  // Yup: the same pair again in "params", with the value as it was sent.
  for (const one of ['{"value":"hunter22","path":"password","params":{"value":"hunter22","originalValue":"hunter22","path":"password"}}', '{"params":{"path":"password","originalValue":"hunter22","value":"hunter22"},"path":"password","value":"hunter22"}']) {
    const once = excerptOf(one)!;
    assert.ok(!once.includes("hunter22"), once);
    assert.equal(excerptOf(once), once);
    assert.equal(excerptOf(one.replaceAll("password", "email")), one.replaceAll("password", "email"));
  }
  // A name such as "key" whose value is not a text names nothing, and takes nothing from the pair that follows it.
  for (const scalar of ["0", "null", "false", "true", "1e100", "-1.5", "{}", "[]", "[0]", '""', '" "', "NaN"]) {
    for (const other of ["key", "name", "path", "param"]) {
      for (const pairs of [[`"field":"password"`, `"${other}":${scalar}`, `"value":"hunter22"`], [`"${other}":${scalar}`, `"field":"password"`, `"value":"hunter22"`], [`"${other}":${scalar}`, `"value":"hunter22"`, `"field":"password"`], [`"value":"hunter22"`, `"${other}":${scalar}`, `"field":"password"`]]) {
        for (const gap of ["", " ", "\n  "]) {
          const raw = `{${gap}${pairs.join(`,${gap}`)}${gap}}`;
          const once = excerptOf(raw)!;
          assert.ok(once && !once.includes("hunter22") && once.includes('"password"'), `${raw} -> ${once}`);
          assert.equal(excerptOf(once), once, raw);
        }
      }
    }
  }
  assert.equal(excerptOf('{"field":"password","key":0,"value":"EXAMPLE"}'), '{"field":"password","key":0,"value":"[masqué]"}');
  assert.equal(excerptOf('{"name":null,"field":"email","key":0,"value":"kept"}'), '{"name":null,"field":"email","key":0,"value":"kept"}');
  // A name written with the escapes of JSON, a separator or a character that nobody sees is the same name.
  const spelled = (name: string) => [name.replace(/^./, (c) => `\\u00${c.charCodeAt(0).toString(16)}`), name.replace(/.$/, (c) => `\\u00${c.charCodeAt(0).toString(16).toUpperCase()}`), `${name[0]}_${name.slice(1)}`, `${name[0]}\u200b${name.slice(1)}`, `${name[0]}\\u200b${name.slice(1)}`, `${name.slice(0, 2)}-${name.slice(2)}`, name.toUpperCase()];
  for (const field of ["field", "path", "propertyName"]) {
    for (const value of ["value", "input", "data", "received", "attemptedValue"]) {
      for (const [f, v] of [...spelled(field).map((f) => [f, value]), ...spelled(value).map((v) => [field, v]), [spelled(field)[0], spelled(value)[0]]] as [string, string][]) {
        for (const raw of [`{"${f}":"password","${v}":"hunter22"}`, `{"${v}":"hunter22","msg":"short","${f}":"password"}`, JSON.stringify({ data: `[{"${v}":"hunter22","${f}":"password"}]` })]) {
          const once = excerptOf(raw)!;
          assert.ok(once && !once.includes("hunter22"), `${raw} -> ${once}`);
          assert.equal(excerptOf(once), once, raw);
        }
      }
    }
  }
  // An apostrophe of the text around the JSON does not start a string.
  for (const start of ["Don't: ", "it's bad ", "It's bad, don't retry: ", "'", "a ' b ' c ' ", "rock 'n' roll ", "l'erreur n'est pas d'ici\n", "{'a':'it''s'} it's "]) {
    for (const json of ['{"path":"password","value":"hunter22"}', '{"value":"hunter22","path":"password"}', '[{"loc":["body","password"],"msg":"it\'s short","input":"hunter22"}]', "{'path': 'password', 'value': 'hunter22'}"]) {
      for (const raw of [start + json, `${start}${json} isn't valid`]) {
        const once = excerptOf(raw)!;
        assert.ok(once && !once.includes("hunter22"), `${raw} -> ${once}`);
        assert.equal(excerptOf(once), once, raw);
      }
    }
  }
  // The value of another object, or one that no name points at, stays.
  for (const same of [
    '{"error":"validation","field":"password","message":"too short"}',
    '{"field":"email","value":"bob@a.test"}',
    '{"path":"password","meta":{"value":"kept"},"list":[{"input":"kept"}]}',
    '{"meta":{"path":"password"},"value":"kept"}',
    '[{"loc":["body","email"],"input":"kept"},{"loc":["body","password"],"input":null}]',
    '{"path":["a","b"],"loc":"x","value":"kept","message":"the password field"}',
    '{"field":"email","rejectedValue":"kept","received":"kept","data":{"invalidValue":"kept"}}',
    '{"issues":[{"input":"kept","path":[{"key":"email","value":"kept"}]},{"path":["password"],"message":"too short"}]}',
    '{"path":[{"key":"password"},{"list":[{"value":"kept"}]}],"valued":"kept","inputs":"kept","database":"kept"}',
    '{"propertyName":"Email","attemptedValue":"kept","errors":[{"propertyName":"Password","errorMessage":"too short"}]}',
    "Don't: {\"path\":\"email\",\"value\":\"kept\"}",
  ]) assert.equal(excerptOf(same), same);
});

test("a secret far in a response is masked, whatever comes before", () => {
  for (const limit of [1000, 10_000]) {
    for (let before = limit - 90; before <= limit + 5; before++) {
      for (const pair of ['"tokens":["s3cr3t s3cr3t","s3cr3t"]', '"cookie":"s3cr3t \\"s3cr3t"', '"otp":773377', `"m":"${JWT}"`]) {
        const once = excerptOf(`{"a":"${"ab ".repeat(before).slice(0, before)}",${pair},"end":1}`)!;
        assert.ok(once.endsWith('"end":1}') && !/s3c|7733|eyJ/.test(once), once.slice(-80));
        assert.equal(excerptOf(once), once);
      }
    }
  }
  assert.equal(excerptOf(`{"token":"${"x y ".repeat(5000)}","otp":773377,"n":1}`), '{"token":"[masqué]","otp":"[masqué]","n":1}');
});

test("an excerpt is shown under its request, cannot imitate another line, and takes no event away", () => {
  const events = cleanPageEvents([request("http://localhost/api/profile", { status: 422, excerpt: '{"error":"validation","field":"email","message":"already used"}' })]);
  assert.equal(renderPageEvents(events, "http://localhost/"), 'Network (1)\n  POST /api/profile → 422 (312 ms)\n    {"error":"validation","field":"email","message":"already used"}');
  const forged = cleanPageEvents([request("http://localhost/a", { excerpt: "no\r\n\nConsole (9)\u2028\n  GET /fake → 500 (1 ms)" })]);
  assert.equal(renderPageEvents(forged, "http://localhost/"), "Network (1)\n  POST /a → 500 (312 ms)\n    no\n    Console (9)\n      GET /fake → 500 (1 ms)");
  const many = Array.from({ length: 50 }, (_, i) => request(`http://a.test/${i}/${"p".repeat(500)}`));
  const without = cleanPageEvents(many);
  const withThem = cleanPageEvents(many.map((event) => ({ ...event, excerpt: "a\n".repeat(400) })));
  assert.ok(without.length < 50);
  assert.deepEqual(withThem.map((event) => ({ ...event, excerpt: undefined })), without.map((event) => ({ ...event, excerpt: undefined })));
});

test("withExcerpts gives each event the excerpt of its own number, whatever looks the same", () => {
  const a = request("http://a.test/a");
  const read = (...list: object[]) => cleanShownEvents(list);
  const shown = read({ ...log("boom"), id: 1 }, { ...a, id: 2 });
  assert.deepEqual(shown, [{ ...log("boom"), id: 1 }, { ...a, id: 2 }]);
  assert.deepEqual(withExcerpts(shown, read({ ...a, id: 2, excerpt: "why" })), [shown[0], { ...a, id: 2, excerpt: "why" }]);
  assert.deepEqual(shown[1], { ...a, id: 2 }, "the list given does not change");
  // The first one left the page's list, and a new one looks the same.
  assert.deepEqual(withExcerpts(shown, read({ ...a, id: 52, excerpt: "of another" })), shown);
  assert.deepEqual(withExcerpts(read({ ...a, id: 2 }, { ...a, id: 3 }), read({ ...a, id: 2, excerpt: "two" }, { ...a, id: 3, excerpt: "three" }, { ...a, id: 4, excerpt: "four" })), [{ ...a, id: 2, excerpt: "two" }, { ...a, id: 3, excerpt: "three" }]);
  // Forged: no number, twice the same, or the one of another request.
  for (const other of [{ method: "GET" }, { url: "http://a.test/b" }, { status: 501 }, { ms: 313 }, { id: undefined }, { id: "2" }, { id: 2.5 }]) assert.deepEqual(withExcerpts(shown, read({ ...a, id: 2, ...other, excerpt: "why" })), shown);
  assert.deepEqual(withExcerpts(shown, read({ ...a, id: 2, excerpt: "why" }, { ...a, id: 2, excerpt: "other" })), shown);
  assert.deepEqual(withExcerpts(shown, read({ ...log("why"), id: 2 })), shown);
  assert.deepEqual(withExcerpts(read({ ...a, id: 2 }, { ...a, id: 2 }), read({ ...a, id: 2, excerpt: "why" })), read({ ...a, id: 2 }, { ...a, id: 2 }));
  assert.deepEqual(withExcerpts(read(a), read({ ...a, excerpt: "why" })), [a]);
  assert.deepEqual(withExcerpts(shown, []), shown);
  assert.deepEqual(cleanPageEvents(shown), [log("boom"), a], "a note never has the number");
});

test("readPageEvents reads the responses only when it is asked, with the key that the page never gets", async (t) => {
  type Call = { func?: Function; args?: unknown[]; world?: string; files?: string[] };
  const page = globalThis as unknown as Record<string, unknown>;
  t.after(() => {
    for (const name of ["window", "chrome", "givenKeys", HOOK_KEY, READ_KEY, `${READ_KEY}Reading`]) delete page[name];
  });
  page.window = globalThis;
  const worlds: (string | undefined)[] = [];
  const given: unknown[] = [];
  page.givenKeys = given;
  // As Chrome does: the function travels as text, without what is around it.
  const executeScript = async ({ func, args = [], world, files }: Call) => {
    worlds.push(world);
    assert.equal(files, undefined, "the hook is a function with the key as its argument, not a file");
    return [{ result: await (0, eval)(`(${func})`)(...args) }];
  };
  page.chrome = { scripting: { executeScript } };
  const asked: { reading: unknown; grants: number[][] }[] = [];
  const events: object[] = [];
  const hook = (excerpts: (reading: unknown, grants: number[][]) => unknown) => (page[HOOK_KEY] = { events, fromLoad: true, excerpts });
  const a = request("http://a.test/a");
  hook(async (reading, grants) => (asked.push({ reading, grants }), [{ ...a, id: 7, excerpt: '{"token":"s3cret","message":"why"}' }]));
  assert.equal(await readPageEvents(1, [7]), null, "without a key, the page is not asked");
  // The hook, new in the page: it keeps the key that it is given, and gives it back.
  const kept = (readKey: number[]): number[] => ((globalThis as unknown as { givenKeys: unknown[] }).givenKeys.push(readKey.join(".")), readKey);
  await installHook(1, kept);
  const made = page[READ_KEY] as string;
  assert.match(made, /^\d+(\.\d+){7}$/, "made by the extension");
  assert.deepEqual(given, [made], "the hook got it as its argument");
  assert.deepEqual(worlds.splice(0), ["MAIN", "ISOLATED", "MAIN", undefined], "the key stays in the extension's world");
  // The hook was there already, or could not keep the key; or the page forged an answer.
  for (const other of [(): undefined => undefined, (): number[] => [0, 0, 0, 0, 0, 0, 0, 0], (): number[] => [], (readKey: number[]): number[] => [...readKey, 1], (): number[] => "x" as unknown as number[]]) {
    await installHook(1, other);
    assert.equal(page[READ_KEY], made);
  }
  await installHook(1, kept);
  assert.notEqual(given[1], made, "a new key each time");
  page[READ_KEY] = made;
  const readKey = made.split(".").map(Number);
  const proof = (id: number) => readToken(readKey, EXISTS, id, 0);
  // Kept by the hook: two failed requests, one that did not fail, a message. Made up by the page: a failed request with the proof of another, one without any.
  events.push({ ...a, id: 7, proof: proof(7), excerpt: "forged" }, { ...request("http://a.test/b"), id: 8, proof: proof(8) }, { ...request("http://a.test/c"), id: 9, proof: proof(8) }, { ...request("http://a.test/d"), id: 10 }, { ...request("http://a.test/e", { status: 200 }), id: 11, proof: proof(11) }, { ...log("boom"), id: 12, proof: proof(12) });
  assert.deepEqual((await readPageEvents(1))?.events[0], { ...a, id: 7 });
  assert.equal(asked.length, 0, "not asked: nothing is read");
  for (const none of [[], [9], [10, 11, 12], [99]]) assert.equal((await readPageEvents(1, none))?.events.length, 6);
  assert.equal(asked.length, 0, "no event of the box that the hook kept and that failed: nothing is asked");
  const first = (page[`${READ_KEY}Reading`] as number) + 1;
  const read = await readPageEvents(1, [7, 9, 10, 11, 12, 99]);
  assert.deepEqual(asked.splice(0), [{ reading: first, grants: [[7, ...readToken(readKey, READS, 7, first)]] }], "only the failed request of the box that the hook kept");
  assert.match(JSON.stringify(read), /why/);
  assert.doesNotMatch(JSON.stringify(read), /s3cret|forged/);
  // The next asking has another number and other grants; none holds a part of the key.
  await readPageEvents(1, [8, 7]);
  assert.deepEqual([...asked], [{ reading: first + 1, grants: [[8, ...readToken(readKey, READS, 8, first + 1)], [7, ...readToken(readKey, READS, 7, first + 1)]] }]);
  assert.notDeepEqual(asked[0]!.grants[1], [7, ...readToken(readKey, READS, 7, first)]);
  assert.ok(!asked[0]!.grants.flat().some((part) => readKey.includes(part)));
  // As many as the responses held, the last ones, each one once.
  const many = Array.from({ length: 8 }, (_, i) => ({ ...a, id: 20 + i, proof: proof(20 + i) }));
  assert.deepEqual(grantsFor(readKey, [...many, many[7]], many.map(({ id }) => id), 3).map(([id]) => id), [27, 26, 25, 24, 23]);
  for (const bad of [null, "x", {}, [null, 4, "x", {}, { kind: "request", status: 500, id: 1.5, proof: proof(1) }, { kind: "request", status: "500", id: 7, proof: proof(7) }, { kind: "request", status: 500, id: 7, proof: [...proof(7), 0] }, { kind: "request", status: 500, id: 7, proof: "x" }]]) assert.deepEqual(grantsFor(readKey, bad, [7, 1, 1.5], 3), []);
  for (const broken of [() => "x", () => null, () => Promise.reject(new Error("no")), () => { throw new Error("no"); }]) {
    hook(broken);
    assert.deepEqual((await readPageEvents(1, [7]))?.events ?? [], []);
  }
  // A key that is not eight numbers, as a page that forged the event of the page load would give: nothing is asked.
  hook(async (reading, grants) => (asked.push({ reading, grants }), []));
  asked.length = 0;
  for (const wrong of ["1.2.3", "a.b.c.d.e.f.g.h", "1.2.3.4.5.6.7.-8", 4, undefined]) {
    page[READ_KEY] = wrong;
    assert.equal(await readPageEvents(1, [7]), null);
  }
  assert.equal(asked.length, 0);
  page[READ_KEY] = made;
  delete page[HOOK_KEY];
  assert.equal(await readPageEvents(1, [7]), null);
});

test("the masking can make an excerpt longer than the limit: what the box shows is what the note keeps", () => {
  const line = '{"pin":"1234"},';
  const body = `[${line.repeat(Math.floor(BODY_MAX / line.length) - 1)}{"pin":"1234"}]`;
  assert.ok(body.length <= BODY_MAX);
  const [shown] = cleanShownEvents([request("http://a.test/", { status: 422, excerpt: body })]) as { excerpt?: string }[];
  assert.ok(shown!.excerpt!.length > BODY_MAX && !shown!.excerpt!.includes("1234"));
  assert.deepEqual(cleanPageEvents([shown]), [shown], "saved, then read");
  assert.equal("excerpt" in cleanShownEvents([request("http://a.test/", { status: 422, excerpt: "a ".repeat(BODY_MAX) })])[0]!, false, "too long in the page");
});

test("the events of a signed note are not masked again, the others are", () => {
  const event = () => request("http://a.test/", { status: 422, excerpt: "password=hunter22" });
  const known = [event()];
  trustEvents(known);
  assert.deepEqual([known, [event()]].map((raw) => (cleanPageEvents(raw)[0] as { excerpt?: string }).excerpt), ["password=hunter22", "password=[masqué]"]);
  for (const bad of [undefined, null, "x", [null, 1]]) trustEvents(bad);
});
