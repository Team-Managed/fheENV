const assert = require("node:assert/strict");
const { parseEnvNode, serializeEnvNode } = require("../src/lib/env-parser-node");

describe("CLI env parser", function () {
  it("parses multiline PEM keys, quoted hashes, escaped chars, and export prefixes", function () {
    const raw = [
      "# header comment",
      'export DB_PASS="abc #def" # trailing comment',
      "PLAIN_HASH=foo#bar # inline comment",
      'ESCAPED="line1\\nline2\\t\\"quoted\\""',
      "SINGLE_LITERAL='keep\\nliteral #and hash'",
      'PRIVATE_KEY="-----BEGIN KEY-----',
      "abc123",
      '-----END KEY-----"',
    ].join("\n");

    const parsed = parseEnvNode(raw);

    assert.deepEqual(parsed, {
      DB_PASS: "abc #def",
      PLAIN_HASH: "foo#bar",
      ESCAPED: 'line1\nline2\t"quoted"',
      SINGLE_LITERAL: "keep\\nliteral #and hash",
      PRIVATE_KEY: "-----BEGIN KEY-----\nabc123\n-----END KEY-----",
    });
  });

  it("round-trips special characters losslessly through serializeEnvNode", function () {
    const original = {
      SIMPLE: "value",
      HASH_SPACE: "secret #1",
      MULTILINE: "a\nb\nc",
      QUOTED: 'say "hi" \\ bye',
    };

    const serialized = serializeEnvNode(original);
    assert.deepEqual(parseEnvNode(serialized), original);
  });
});
