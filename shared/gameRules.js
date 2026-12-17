const { COLORS } = require("./constants");

function createDeck() {
  const deck = [];
  COLORS.forEach((color) => {
    deck.push({ id: `${color}-0`, color, type: "number", value: "0" });
    for (let n = 1; n <= 9; n++) {
      deck.push({ id: `${color}-${n}-a`, color, type: "number", value: String(n) });
      deck.push({ id: `${color}-${n}-b`, color, type: "number", value: String(n) });
    }
    ["skip", "reverse", "draw2"].forEach((type) => {
      deck.push({ id: `${color}-${type}-a`, color, type, value: type });
      deck.push({ id: `${color}-${type}-b`, color, type, value: type });
    });
  });
  for (let i = 0; i < 4; i++) {
    deck.push({ id: `wild-${i}`, color: "wild", type: "wild", value: "wild" });
    deck.push({ id: `wild4-${i}`, color: "wild", type: "wild4", value: "wild4" });
  }
  return shuffle(deck);
}

function shuffle(cards) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

function cardMatches(card, topCard, activeColor) {
  if (card.type === "wild" || card.type === "wild4") return true;
  return card.color === activeColor ||
    (topCard && card.type === topCard.type && card.type !== "number") ||
    (topCard && card.type === "number" && topCard.type === "number" && card.value === topCard.value);
}

function isWild4Legal(hand, activeColor) {
  return !hand.some((card) => card.color !== "wild" && card.color === activeColor);
}

module.exports = { createDeck, shuffle, cardMatches, isWild4Legal };
