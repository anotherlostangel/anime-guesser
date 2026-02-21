import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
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

  assert.match(html, /Итоги/);
  assert.match(html, /Сессия остановлена/);
  assert.match(html, />10</);
  assert.match(html, />7</);
  assert.match(html, />3</);
  assert.match(html, /70%/);
  assert.match(html, /2\.40 сек/);
  assert.match(html, /На главную/);
  assert.match(html, /Играть снова/);
  assert.match(html, /Последние ответы/);
});
