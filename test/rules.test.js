const test = require("node:test");
const assert = require("node:assert/strict");
const { createDeck, cardMatches, isWild4Legal } = require("../shared/gameRules");

test("UNO deck contains 108 cards", () => {
  assert.equal(createDeck().length, 108);
});

test("number card matches color or number", () => {
  assert.equal(cardMatches({ type: "number", value: "5", color: "red" }, { type: "number", value: "5", color: "blue" }, "blue"), true);
  assert.equal(cardMatches({ type: "number", value: "5", color: "red" }, { type: "number", value: "8", color: "blue" }, "blue"), false);
});

test("wild cards always match", () => {
  assert.equal(cardMatches({ type: "wild", color: "wild" }, { type: "number", value: "9", color: "red" }, "red"), true);
});

test("wild four is illegal with a matching color", () => {
  const hand = [{ type: "number", color: "blue", value: "3" }, { type: "wild", color: "wild" }];
  assert.equal(isWild4Legal(hand, "blue"), false);
  assert.equal(isWild4Legal([{ type: "number", color: "red", value: "3" }], "blue"), true);
});
