import assert from "node:assert/strict";
import { test } from "node:test";
import { PARTS, avatarMarkup, cleanAvatar, describeAvatar, optionOf, randomAvatar, withOption } from "../../js/avatar.js";
import { Game } from "../../js/game.js";
import { parseQuiz } from "../../js/quiz.js";

test("n'accepte que des codes désignant des pièces existantes", () => {
	assert.equal(cleanAvatar("0123e1"), "0123e1");
	for (const code of [null, 12, "", "00000", "0000000", "0000f0", "00000b", "a00000", "00000<", "000000\n", ["0", "0", "0", "0", "0", "0"], { length: 6 }]) {
		assert.equal(cleanAvatar(code), null, JSON.stringify(code));
	}
});

test("des centaines de milliers de combinaisons, toutes dessinables", () => {
	assert.ok(PARTS.reduce((total, { options }) => total * options.length, 1) > 500_000);
	PARTS.forEach(({ options }, part) => options.forEach((_, option) => {
		const code = withOption("000000", part, option);
		assert.equal(cleanAvatar(code), code);
		assert.equal(optionOf(code, part), option);
		assert.doesNotMatch(avatarMarkup(code), /undefined|NaN|style=|<script/);
	}));
	assert.ok(cleanAvatar(randomAvatar(() => 0.9999)));
	assert.match(describeAvatar("000001"), /accessoire : lunettes rondes/);
	assert.equal(avatarMarkup("n'importe quoi"), avatarMarkup("000000"));
});

test("l'avatar suit le joueur, et ne change plus une fois la partie lancée", () => {
	const quiz = parseQuiz({ questions: [{ question: "Un", answers: ["a", "b"], correct: 0 }] });
	const game = new Game(quiz);
	assert.equal(game.join("A", "Ana", "111111").player.avatar, "111111");
	assert.ok(cleanAvatar(game.join("B", "Bob", "<svg>").player.avatar));
	assert.equal(game.setAvatar("A", "zzzzzz"), false);
	assert.equal(game.setAvatar("A", "222222"), true);
	game.nextQuestion();
	assert.equal(game.setAvatar("A", "333333"), false);
	assert.equal(game.join("A", "Ana", "333333").player.avatar, "222222");
	assert.equal(game.viewFor("A").avatar, "222222");
	assert.equal(game.hostView().players[0].avatar, "222222");
	assert.equal(game.restart(quiz).players.get("A").avatar, "222222");
	assert.equal(Game.restore("", game.questions, structuredClone(game.snapshot())).players.get("A").avatar, "222222");
});
