// Bilan de fin de partie, réservé à l'animateur. Calculs purs : ni DOM, ni réseau, ni jeton dans le résultat.

const MAX_TIED = 3;
const LAST_SECOND_MS = 2000;
const PHOTO_FINISH_MS = 300;

const average = values => (values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const share = (part, whole) => (whole > 0 ? part / whole : null);
const count = (number, word) => `${number} ${word}${number > 1 ? "s" : ""}`;
const place = rank => (rank === 1 ? "1re" : `${rank}e`);

export const formatSeconds = (ms, digits = 1) => (ms === null ? "–" : `${(ms / 1000).toFixed(digits).replace(".", ",")} s`);
export const formatPercent = ratio => (ratio === null ? "–" : `${Math.round(ratio * 100)} %`);

const isAsked = ({ state }) => state !== "absent" && state !== "void";

function bestRun(results) {
	let best = 0;
	let run = 0;
	for (const { state } of results) {
		if (state !== "void") {
			run = state === "ok" ? run + 1 : 0;
		}
		best = Math.max(best, run);
	}
	return best;
}

/** Résultat d'un joueur à une question : juste, faux, sans réponse, posée avant son arrivée, ou annulée. */
function readResult(player, index, isVoid) {
	const answer = player.answers[index];
	if (!answer || isVoid) {
		return { state: !answer && index < (player.since ?? 0) ? "absent" : isVoid ? "void" : "none", choices: [], elapsed: null, gained: 0 };
	}
	return { state: answer.ok ? "ok" : "ko", choices: answer.choices, elapsed: answer.elapsed, gained: answer.gained };
}

function describePlayer({ player, rank }, asked) {
	const results = asked.map(({ isVoid }, index) => readResult(player, index, isVoid));
	const given = results.filter(result => result.elapsed !== null);
	const correct = given.filter(result => result.state === "ok").length;
	return {
		id: player.id,
		name: player.name,
		avatar: player.avatar,
		rank,
		score: player.score,
		asked: results.filter(isAsked).length,
		answered: given.length,
		correct,
		success: share(correct, given.length),
		averageMs: average(given.map(result => result.elapsed)),
		bestStreak: bestRun(results),
		results
	};
}

const person = ({ id, name, avatar }) => ({ id, name, avatar });

function describeQuestion(question, index, players) {
	const given = players.map(player => ({ player, result: player.results[index] }));
	const answered = given.filter(({ result }) => result.elapsed !== null);
	const found = answered.filter(({ result }) => result.state === "ok").sort((a, b) => a.result.elapsed - b.result.elapsed);
	return {
		text: question.text,
		multiple: question.multiple,
		isVoid: Boolean(question.isVoid),
		asked: given.filter(({ result }) => isAsked(result)).length,
		answered: answered.length,
		correct: found.length,
		success: share(found.length, answered.length),
		averageMs: average(answered.map(({ result }) => result.elapsed)),
		first: found.length > 0 ? { ...person(found[0].player), elapsed: found[0].result.elapsed } : null,
		silent: given.filter(({ result }) => result.state === "none").map(({ player }) => player.name),
		answers: question.answers.map(({ text, correct, isNone }, choice) => ({ text, correct, ...(isNone ? { isNone } : {}), votes: answered.filter(({ result }) => result.choices.includes(choice)).length })),
		highlight: null
	};
}

/** Met en avant la question la mieux et la moins bien réussie, si elles se distinguent. */
function highlightQuestions(questions) {
	const rated = questions.filter(question => question.success !== null).sort((a, b) => b.success - a.success);
	if (rated.length > 1 && rated[0].success !== rated.at(-1).success) {
		rated[0].highlight = "easiest";
		rated.at(-1).highlight = "hardest";
	}
}

/** Les joueurs qui ont la meilleure valeur. Trop d'ex æquo : la récompense n'aurait plus de sens. */
function winnersOf(players, valueOf, isEnough = () => true) {
	const rated = players.map(player => ({ player, value: valueOf(player) })).filter(({ value }) => value !== null && isEnough(value));
	const best = Math.max(...rated.map(({ value }) => value));
	const winners = rated.filter(({ value }) => value === best).map(({ player }) => player);
	return winners.length > 0 && winners.length <= MAX_TIED ? { winners, best } : null;
}

/** Plus mauvaise place occupée après une question, une fois le joueur arrivé. */
function worstRank(player, players) {
	const totalAt = (other, index) => other.results.slice(0, index + 1).reduce((sum, result) => sum + result.gained, 0);
	let worst = 1;
	for (let index = 0; index < player.results.length; index++) {
		if (player.results[index].state !== "absent") {
			const mine = totalAt(player, index);
			worst = Math.max(worst, 1 + players.filter(other => totalAt(other, index) > mine).length);
		}
	}
	return worst;
}

function spread(player) {
	const times = player.results.map(result => result.elapsed).filter(time => time !== null);
	const middle = average(times);
	return Math.sqrt(average(times.map(time => (time - middle) ** 2)));
}

function findAwards(players, questions, durations) {
	const played = questions.filter(question => !question.isVoid).length;
	if (players.length < 2 || played === 0) {
		return [];
	}
	const awards = [];
	const give = (title, text, winners) => awards.push({ title, text, winners: winners.map(person) });
	// Une ou deux réponses chanceuses ne suffisent pas pour une moyenne.
	const regulars = players.filter(player => player.answered >= Math.max(2, played / 2));

	const fastest = winnersOf(regulars, player => -player.averageMs);
	if (fastest) {
		give("L'éclair", `${formatSeconds(-fastest.best)} en moyenne pour répondre.`, fastest.winners);
	}
	const streak = winnersOf(players, player => player.bestStreak, value => value >= 3);
	if (streak) {
		give("En feu", `${streak.best} bonnes réponses d'affilée.`, streak.winners);
	}
	const worst = new Map(players.map(player => [player, worstRank(player, players)]));
	const comeback = winnersOf(players, player => worst.get(player) - player.rank, value => value >= 2);
	if (comeback) {
		const [first] = comeback.winners;
		give("La remontée", comeback.winners.length === 1 ? `De la ${place(worst.get(first))} à la ${place(first.rank)} place.` : `${comeback.best} places reprises.`, comeback.winners);
	}
	const steady = played >= 3 ? winnersOf(players.filter(player => player.answered === played), player => -spread(player)) : null;
	if (steady) {
		give("Le métronome", "Toujours le même tempo, question après question.", steady.winners);
	}
	const allTimes = average(players.flatMap(player => player.results.map(result => result.elapsed).filter(time => time !== null)));
	const wrongTimes = player => player.results.filter(result => result.state === "ko").map(result => result.elapsed);
	const hasty = winnersOf(players.filter(player => wrongTimes(player).length >= 2), player => -average(wrongTimes(player)), value => -value < allTimes);
	if (hasty) {
		give("Plus vite que son ombre", `Dégaine en ${formatSeconds(-hasty.best)}… et vise à côté, avec panache.`, hasty.winners);
	}

	const finds = questions.flatMap((question, index) => players.filter(player => player.results[index].state === "ok").map(player => ({ player, index, elapsed: player.results[index].elapsed })));
	const alone = finds.find(({ index }) => questions[index].correct === 1 && questions[index].answered >= 3);
	if (alone) {
		give("En solo", `Personne d'autre n'a trouvé la question ${alone.index + 1}.`, [alone.player]);
	}
	const late = finds.map(find => ({ ...find, left: Math.max(0, durations[find.index] - find.elapsed) })).sort((a, b) => a.left - b.left)[0];
	if (late && late.left <= LAST_SECOND_MS) {
		give("Sur le fil", `Bonne réponse à ${formatSeconds(late.left)} de la fin, question ${late.index + 1}.`, [late.player]);
	}
	const finishes = questions.flatMap((_, index) => {
		const [first, second] = finds.filter(find => find.index === index).sort((a, b) => a.elapsed - b.elapsed);
		return second && second.elapsed > first.elapsed ? [{ index, first, second, gap: second.elapsed - first.elapsed }] : [];
	}).sort((a, b) => a.gap - b.gap);
	if (finishes.length > 0 && finishes[0].gap <= PHOTO_FINISH_MS) {
		const { index, first, second, gap } = finishes[0];
		give("Photo-finish", `${first.player.name} devance ${second.player.name} de ${formatSeconds(Math.max(10, gap), 2)}, question ${index + 1}.`, [first.player, second.player]);
	}
	return awards;
}

export function buildReport(game) {
	const played = game.playedCount;
	const asked = game.questions.slice(0, played);
	const voided = asked.filter(question => question.isVoid).length;
	// Arrivé après la dernière question : rien à raconter.
	const players = game.ranking().map(entry => describePlayer(entry, asked)).filter(player => player.results.some(({ state }) => state !== "absent"));
	const questions = asked.map((question, index) => describeQuestion(question, index, players));
	highlightQuestions(questions);
	const sum = key => players.reduce((total, player) => total + player[key], 0);
	return {
		title: game.title,
		summary: {
			players: players.length,
			questions: played - voided,
			total: game.questions.length - voided,
			participation: share(sum("answered"), sum("asked")),
			success: share(sum("correct"), sum("answered")),
			averageMs: average(players.flatMap(player => player.results.map(result => result.elapsed).filter(time => time !== null)))
		},
		awards: findAwards(players, questions, asked.map(question => question.duration * 1000)),
		players,
		questions
	};
}

/** Le bilan d'un joueur : ses résultats et ceux de la salle entière, jamais ceux d'un autre. */
export function buildPlayerReport(game, token) {
	const { players, questions, summary, awards } = buildReport(game);
	const entry = game.ranking().find(({ player }) => player.token === token);
	const { id, rank, score, asked, answered, correct, averageMs, bestStreak, results } = describePlayer(entry, game.questions.slice(0, questions.length));
	return {
		rank, score, asked, answered, correct, averageMs, bestStreak,
		playerCount: game.players.size,
		roomAverageMs: players.length > 1 ? summary.averageMs : null,
		questions: questions.map(({ text, answers, correct: found, asked: present }, index) => ({
			text,
			explanation: game.questions[index].explanation,
			answers: answers.map(({ votes, ...answer }) => answer),
			found: share(found, present),
			...results[index]
		})),
		awards: game.areAwardsShared ? awards.map(({ title, text, winners }) => ({
			title, text, winners: winners.map(winner => ({ name: winner.name, avatar: winner.avatar, isMe: winner.id === id }))
		})) : null
	};
}

const MARKS = { ok: "✓", ko: "✗" };

/** Deux tableaux, joueurs puis questions, lisibles dans un tableur français. */
export function reportToCsv({ players, questions }) {
	const cell = value => {
		const text = String(value);
		// Un pseudo commençant par « = » ne doit pas devenir une formule.
		return `"${(/^[=+\-@\t]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
	};
	const describe = ({ state, choices, elapsed }, index) => {
		if (!(state in MARKS)) {
			return { none: "", absent: "pas encore là", void: "annulée" }[state];
		}
		return `${MARKS[state]} ${choices.map(choice => questions[index].answers[choice].text).join(" + ")} (${formatSeconds(elapsed)})`;
	};
	const rows = [
		["Rang", "Joueur", "Score", "Réponses données", "Questions posées", "Bonnes réponses", "Réussite", "Temps moyen", "Meilleure série", ...questions.map(({ text }, index) => `Q${index + 1} : ${text}`)],
		...players.map(player => [
			player.rank, player.name, player.score, player.answered, player.asked, player.correct, formatPercent(player.success), formatSeconds(player.averageMs), player.bestStreak,
			...player.results.map(describe)
		]),
		[],
		["Question", "Énoncé", "Réponses données", "Questions posées", "Bonnes réponses", "Réussite", "Temps moyen", "Premier à trouver", "Votes", "Sans réponse"],
		...questions.map((question, index) => [
			index + 1, question.isVoid ? `${question.text} (annulée)` : question.text, question.answered, question.asked, question.correct, formatPercent(question.success), formatSeconds(question.averageMs), question.first?.name ?? "",
			question.answers.map(({ text, votes }) => `${text} : ${votes}`).join(" | "), question.silent.join(", ")
		])
	];
	return `\uFEFF${rows.map(row => row.map(cell).join(";")).join("\r\n")}`;
}
