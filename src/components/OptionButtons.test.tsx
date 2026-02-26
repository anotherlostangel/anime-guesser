import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import OptionButtons from "./OptionButtons";

const options = [
  { id: "a", key: "a", slug: "a", titleRu: "Anime A" },
  { id: "b", key: "b", slug: "b", titleRu: "Anime B" },
  { id: "c", key: "c", slug: "c", titleRu: "Anime C" },
  { id: "d", key: "d", slug: "d", titleRu: "Anime D" },
];

test("option buttons reveal correct answer after wrong selection", () => {
  const html = renderToStaticMarkup(
    <OptionButtons
      options={options}
      onSelect={() => {}}
      disabled
      selectedId="b"
      selectedIsCorrect={false}
      revealCorrectId="a"
      showResult
    />
  );

  assert.match(html, /option--wrong/);
  assert.match(html, /option--correct/);
});

test("option buttons do not reveal correct answer before result phase", () => {
  const html = renderToStaticMarkup(
    <OptionButtons
      options={options}
      onSelect={() => {}}
      disabled={false}
      selectedId={null}
      selectedIsCorrect={null}
      revealCorrectId="a"
      showResult={false}
    />
  );

  assert.doesNotMatch(html, /option--correct/);
});

test("option buttons use index-only aria labels", () => {
  const html = renderToStaticMarkup(
    <OptionButtons
      options={options}
      onSelect={() => {}}
      disabled={false}
      selectedId={null}
      selectedIsCorrect={null}
      showResult={false}
    />
  );

  assert.match(html, /aria-label="Вариант 1"/);
  assert.match(html, /aria-label="Вариант 4"/);
});
