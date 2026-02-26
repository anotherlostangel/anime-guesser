import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import RoundTimer from "./RoundTimer";

test("timer gets warning class on last seconds of answering phase", () => {
  const html = renderToStaticMarkup(
    <RoundTimer phase="answering" secondsLeft={3} totalSeconds={15} />
  );

  assert.match(html, /game-timer--warning/);
  assert.match(html, /scaleX\(0.2\)/);
});

test("timer does not use warning class outside answering phase", () => {
  const html = renderToStaticMarkup(
    <RoundTimer phase="result" secondsLeft={3} totalSeconds={15} />
  );

  assert.doesNotMatch(html, /game-timer--warning/);
  assert.match(html, /game-timer__state/);
});
