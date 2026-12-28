import { expect, test } from "bun:test";
import { webUrlsIn } from "../../../../src/shared/text/web-urls";

const urls = (text: string) => webUrlsIn(text).map((found) => found.url);

test.each([
  ["Local: http://localhost:3000/", ["http://localhost:3000/"]],
  ["see https://a.example.com/b?c=d#e.", ["https://a.example.com/b?c=d#e"]],
  ["(https://a.example.com/wiki/X_(y))", ["https://a.example.com/wiki/X_(y)"]],
  [
    "[https://a.example.com](https://b.example.com)",
    ["https://a.example.com", "https://b.example.com"],
  ],
  ['{"url":"https://a.example.com/x","n":1}', ["https://a.example.com/x"]],
  ["**https://a.example.com**", ["https://a.example.com"]],
  ["│ https://a.example.com/x│", ["https://a.example.com/x"]],
  ["http://localhost:3000에서 확인", ["http://localhost:3000"]],
  ["https://a.example.com/docs를 보세요", ["https://a.example.com/docs"]],
  ["https://ko.wikipedia.org/wiki/서울", ["https://ko.wikipedia.org/wiki/서울"]],
  ["https://a.example.com/s?q=서울。", ["https://a.example.com/s?q=서울"]],
  ["https://a.example.com/very/lo…", []],
  ["https://a.example.com/very/lo...", ["https://a.example.com/very/lo"]],
  ["http:// https:// ftp://a.example.com file:///x", []],
])("the addresses in %p", (text, found) => {
  expect(urls(text)).toEqual(found);
});

test("each is where its text is", () => {
  const text = "한글 https://a.example.com, https://b.example.com)";
  for (const { start, end, url } of webUrlsIn(text)) expect(text.slice(start, end)).toBe(url);
  expect(webUrlsIn(text)).toHaveLength(2);
});
