/**
 * dsh-code-nav — 查找的「正则模式」不变量。
 *
 * 默认仍是字面子串；打开正则开关后：
 * - 元字符按模式解释，`^` / `$` 按行锚定（`m` 标志），「Aa」开关照旧生效；
 * - 非法模式不抛异常，而是返回可展示的错误（界面据此提示，而不是谎报「无匹配」）；
 * - 零宽匹配（`^`、`\b`）必须终止并计入结果，渲染成 2px 标记而不是凭空消失；
 * - 分页扫描与字面量模式共用同一套行号平移 / 上限语义。
 * 最后两条断言钉住客户端接线（模板源码 + 构建产物），防止只改了纯函数而界面没接。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../scripts/build.mjs";
import {
	MAX_MATCHES,
	appendScannedMatches,
	compileSearchRegExp,
	findMatches,
	spansOfLine
} from "../src/search.js";

test("regex search: queries stay literal unless the mode is on", () => {
	// 字面量模式下 `a.c` 只匹配「a.c」本身（`.` 就是点）
	const literal = findMatches("abc\na.c", "a.c", {});
	assert.deepEqual(literal.map((m) => [m.line, m.col]), [[1, 0]]);
	// 正则模式下同一个查询也匹配 abc（`.` 是任意字符）
	const pattern = findMatches("abc\na.c", "a.c", { regex: true });
	assert.deepEqual(pattern.map((m) => [m.line, m.col]), [[0, 0], [1, 0]]);
});

test("regex search: metacharacters and quantifiers match as a pattern", () => {
	const text = "foo123 bar4567\nid=0x2f";
	const digits = findMatches(text, "\\d+", { regex: true });
	assert.deepEqual(
		digits.map((m) => [m.line, m.col, m.end - m.start]),
		[[0, 3, 3], [0, 10, 4], [1, 3, 1], [1, 5, 1]]
	);
	// 交替 + 分组（字面量模式里这些括号只会匹配它们自己）
	const ids = findMatches(text, "(?:foo|bar)\\d+", { regex: true });
	assert.deepEqual(ids.map((m) => [m.line, m.col, m.end - m.start]), [[0, 0, 6], [0, 7, 7]]);
});

test("regex search: ^ and $ anchor to line boundaries", () => {
	const text = "import a\nimport b\nexport c";
	assert.deepEqual(findMatches(text, "^import", { regex: true }).map((m) => m.line), [0, 1]);
	// `$` 也要按行锚定（m 标志），而不是只匹配整份文件的末尾
	assert.deepEqual(findMatches(text, "b$", { regex: true }).map((m) => [m.line, m.col]), [[1, 7]]);
	assert.deepEqual(findMatches(text, "c$", { regex: true }).map((m) => [m.line, m.col]), [[2, 7]]);
});

test("regex search: the Aa toggle still controls case sensitivity", () => {
	const text = "Foo foo FOO";
	assert.equal(findMatches(text, "foo", { regex: true }).length, 3);
	const strict = findMatches(text, "foo", { regex: true, caseSensitive: true });
	assert.deepEqual(strict.map((m) => m.col), [4]);
	// 编译结果的标志位与开关一致
	const insensitive = compileSearchRegExp("x", {});
	assert.ok(insensitive.re !== null);
	assert.equal(insensitive.re.flags.includes("g"), true);
	assert.equal(insensitive.re.flags.includes("m"), true);
	assert.equal(insensitive.re.flags.includes("i"), true);
	const sensitive = compileSearchRegExp("x", { caseSensitive: true });
	assert.ok(sensitive.re !== null);
	assert.equal(sensitive.re.flags.includes("i"), false);
});

test("regex search: an invalid pattern reports its error instead of throwing", () => {
	const missingParen = compileSearchRegExp("(abc", {});
	assert.equal(missingParen.re, null);
	assert.equal(typeof missingParen.error, "string");
	assert.ok(missingParen.error.length > 0, "错误文案要能展示给用户");
	// 空查询表示「还没开始搜」，不是错误
	assert.deepEqual(compileSearchRegExp("", {}), { re: null, error: null });
	// findMatches 在非法模式下安静返回空数组；文案由 compileSearchRegExp 提供
	assert.deepEqual(findMatches("anything", "(abc", { regex: true }), []);
	// 文本里真的有 "(abc" 也不该被当成字面量匹配
	assert.deepEqual(findMatches("(abc", "(abc", { regex: true }), []);
	// 其它常见非法输入同样不抛
	for (const bad of ["[a-", "*", "a{2,1}", "\\"]) {
		assert.equal(compileSearchRegExp(bad, {}).re, null, bad);
		assert.deepEqual(findMatches("(", bad, { regex: true }), [], bad);
	}
});

test("regex search: zero-width matches terminate and are reported", () => {
	const anchors = findMatches("ab\ncd\n", "^", { regex: true });
	assert.deepEqual(
		anchors.map((m) => [m.line, m.col, m.end - m.start]),
		[[0, 0, 0], [1, 0, 0], [2, 0, 0]]
	);
	// `\b` 在词边界产生零宽命中：既不能把 exec 循环卡死，也不能漏掉任何一处
	const boundaries = findMatches("aa bb", "\\b", { regex: true });
	assert.deepEqual(boundaries.map((m) => m.col), [0, 2, 3, 5]);
	// 精确断言数值型坐标，避免「零宽 = 长度 1」的假实现蒙混过关
	assert.deepEqual(boundaries[0], { start: 0, end: 0, line: 0, col: 0 });
});

test("regex search: the 2000-match cap still applies and is marked", () => {
	const hits = findMatches("x ".repeat(MAX_MATCHES + 1), "x", { regex: true });
	assert.equal(hits.length, MAX_MATCHES);
	assert.equal(hits.capped, true, "确实还有第 2001 处时要标记 capped（界面显示 2000+）");
});

test("regex search: paged scanning shifts regex hits like literal hits", () => {
	const first = findMatches("id=10\nid=20\n", "id=\\d+", { regex: true });
	assert.deepEqual(first.map((m) => m.col), [0, 0]);
	const merged = appendScannedMatches([], first, 40, MAX_MATCHES);
	assert.deepEqual(
		merged.matches.map((m) => [m.line, m.col, m.end - m.start]),
		[[40, 0, 5], [41, 0, 5]]
	);
	assert.equal(merged.capped, false);
	// 页内命中上限同样传递给合并器
	const cappedPage = findMatches("y ".repeat(MAX_MATCHES + 1), "y", { regex: true });
	assert.equal(appendScannedMatches([], cappedPage, 0, MAX_MATCHES).capped, true);
});

test("regex search: a zero-width match renders as a marker span", () => {
	const segs = [{ text: "abc", cls: "" }];
	assert.deepEqual(spansOfLine("abc", segs, [{ col: 1, end: 1 }], 0), [
		{ text: "a", cls: "" },
		{ text: "", cls: "", match: true, current: true, zeroWidth: true },
		{ text: "bc", cls: "" }
	]);
	// 行尾（col === 文本长度）也要有标记，且拼接文本必须仍等于原文
	const atEnd = spansOfLine("abc", segs, [{ col: 3, end: 3 }], -1);
	assert.equal(atEnd.map((s) => s.text).join(""), "abc");
	assert.deepEqual(atEnd[atEnd.length - 1], {
		text: "", cls: "", match: true, current: false, zeroWidth: true
	});
	// 有宽度的普通匹配不受新逻辑影响
	assert.deepEqual(spansOfLine("abc", segs, [{ col: 1, end: 2 }], 0), [
		{ text: "a", cls: "" },
		{ text: "b", cls: "", match: true, current: true },
		{ text: "c", cls: "" }
	]);
});

test("regex search: the client wires the mode through search, scanning and the toolbar", () => {
	// bundle 是构建产物，这里断言模板源码（构建前的唯一事实来源）
	const template = readFileSync(new URL("../scripts/client.template.js", import.meta.url), "utf8");
	// 开关状态 + 工具条按钮（中英文案都在，aria-pressed 跟随状态）
	assert.match(template, /const \[regex, setRegex\] = react\.useState\(false\)/);
	assert.match(template, /"search\.regex": "正则表达式/);
	assert.match(template, /"search\.regex": "Regular expression/);
	assert.match(template, /"search\.regexInvalid": "正则表达式无效：\{message\}"/);
	assert.match(template, /"search\.regexInvalid": "Invalid regular expression: \{message\}"/);
	assert.match(template, /className: "cn-mini" \+ \(regex \? " on" : ""\)/);
	assert.match(template, /"aria-pressed": regex/);
	// 内存正文 / 已加载块 / 后台分页扫描三条路径都要带上 regex
	const withRegex = template.match(/__cn\.findMatches\([^;\n]*\{ caseSensitive, regex \}/g) ?? [];
	assert.equal(withRegex.length, 3, "三条查找路径都要透传 regex");
	// 非法正则要明确报错，而不是显示「无匹配」；扫描遇到非法模式直接收起
	assert.match(template, /compileSearchRegExp\(deferredQuery, \{ caseSensitive \}\)\.error/);
	assert.match(template, /t\("search\.regexInvalid"\)/);
	assert.match(template, /compiled\.re === null/);
	assert.match(template, /searchError === null \? t\("search\.noMatch"\)/);
	// 零宽匹配的标记样式与 LineRow 的接线
	assert.match(template, /sp\.zeroWidth === true \? " cn-zero"/);
	assert.match(template, /\.cn-m\.cn-zero,\.cn-code-wrap \.cn-cu\.cn-zero/);
});

test("regex search: the built bundle ships the mode", () => {
	const bundle = readFileSync(join(ROOT, "lib", "client.js"), "utf8");
	assert.match(bundle, /function compileSearchRegExp\(/);
	assert.match(bundle, /function searchFlags\(/);
	assert.match(bundle, /__cn\.compileSearchRegExp\(/);
	assert.match(bundle, /zeroWidth: true/);
	assert.match(bundle, /cn-zero/);
});
