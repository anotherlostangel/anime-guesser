import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { i18n } from "../lib/i18n";
import Results from "./Results";

test("results screen renders session summary after exit", () => {
  const html = renderToStaticMarkup(
    <Results
      score={7}
      streak={2}
      maxStreak={5}
      answered={10}
      correct={7}
      wrong={3}
      accuracy={70}
      averageAnswerMs={2400}
      endedBy="exit"
      recentAnswers={[
        {
          questionId: "q1",
          correctAnimeId: "a",
          correctTitle: "Anime A",
          selectedAnimeId: "a",
          selectedTitle: "Anime A",
          isCorrect: true,
          elapsedMs: 1800,
        },
        {
          questionId: "q2",
          correctAnimeId: "b",
          correctTitle: "Anime B",
          selectedAnimeId: "x",
          selectedTitle: "Anime X",
          isCorrect: false,
          elapsedMs: 3000,
        },
      ]}
      onMenu={() => {}}
      onReplay={() => {}}
    />
  );

  assert.match(html, new RegExp(i18n.results.title));
  assert.match(html, new RegExp(i18n.results.exitBadge));
  assert.match(html, />10</);
  assert.match(html, />7</);
  assert.match(html, />3</);
  assert.match(html, /70%/);
  assert.match(html, /2\.40/);
  assert.match(html, new RegExp(i18n.common.home));
  assert.match(html, new RegExp(i18n.results.replayButton));
  assert.match(html, new RegExp(i18n.results.recentAnswers));
});
