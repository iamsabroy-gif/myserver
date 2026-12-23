import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engine, typed, moved, shifted, renamed, Err } from '../public/js/formula.js';
import { readRows, cellOf } from '../public/js/sheetfile.js';

const cells = new Map();
const put = (at, text) => {
  const [, c, r] = /([A-Z]+)(\d+)/.exec(at);
  cells.set(`${r - 1},${c.charCodeAt(0) - 65}`, text[0] === '=' ? { f: text.slice(1) } : { v: typed(text) });
};
Object.entries({ A1: '1', A2: '2', A3: '3', A4: 'apple', A5: 'Apricot', B1: '10', B2: '20', B3: '30', B4: '40', B5: '50', C1: '2024-01-31', D1: '=D2', D2: '=D1', E1: '50%', E2: '1,234.5' }).forEach((x) => put(...x));

test('formulas give what other spreadsheets give', () => {
  const e = engine([{ name: 'Main', cells }, { name: 'My Data', cells: new Map([['0,0', { v: 7 }]]) }]);
  for (const [f, want] of [
    ['1+2*3', 7],
    ['-2^2', 4],
    ['2^3^2', 64],
    ['0.1+0.2', 0.3],
    ['SUM(A1:A5)', 6],
    ['SUM(A:A)', 6],
    ['AVERAGE(A1:A3)', 2],
    ['COUNT(A1:A5)', 3],
    ['COUNTA(A1:A9)', 5],
    ['IF(A1>0,"yes","no")', 'yes'],
    ['A1&"-"&A4', '1-apple'],
    ['1/0', '#DIV/0!'],
    ['IFERROR(1/0,"x")', 'x'],
    ['D1', '#CIRC!'],
    ['COUNTIF(A1:A5,"ap*")', 2],
    ['SUMIF(A1:A5,">=2",B1:B5)', 50],
    ['SUMIF(A1:A3,2)', 2],
    ['SUMIFS(B1:B5,A1:A5,">1",B1:B5,"<30")', 20],
    ['VLOOKUP("apple",A1:B5,2,FALSE)', 40],
    ['VLOOKUP(2.5,A1:B3,2)', 20],
    ['INDEX(B1:B5,MATCH("Apricot",A1:A5,0))', 50],
    ["'My Data'!A1*2", 14],
    ['Nope!A1', '#REF!'],
    ['FOO(1)', '#NAME?'],
    ['1+', '#NAME?'],
    ['YEAR(C1)', 2024],
    ['MONTH(EDATE(C1,1))', 2],
    ['DAY(EDATE(C1,1))', 29],
    ['DAY(EOMONTH(C1,0))', 31],
    ['DATE(2024,1,31)=C1', true],
    ['E1*2', 1],
    ['E2', 1234.5],
    ['ROUND(2.5,0)', 3],
    ['ROUND(-2.5,0)', -3],
    ['ROUND(1.005,2)', 1.01],
    ['ROUND(1234,-2)', 1200],
    ['MOD(-3,5)', 2],
    ['MOD(5.5,0.1)', 0],
    ['A4+1', '#VALUE!'],
    ['"5"+1', 6],
    ['SUM("5",TRUE)', 6],
    ['MAX(A1:B5)', 50],
    ['MEDIAN(1,2,3,10)', 2.5],
    ['ROUND(PMT(0.05/12,360,-200000),2)', 1073.64],
    ['SUMPRODUCT(A1:A3,B1:B3)', 140],
    ['LEFT("hello",2)&RIGHT("hello",2)&MID("hello",3,1)', 'helol'],
    ['TEXTJOIN(", ",TRUE,A1:A4)', '1, 2, 3, apple'],
    ['AND(A1=1,A2=2)', true],
    ['NOT(1=2)', true],
    ['A9=0', true],
    ['A9=""', true],
    ['A4="APPLE"', true],
    ['XLOOKUP("zz",A1:A5,B1:B5,"none")', 'none'],
    ['10%', 0.1],
    ['SUM(A1;A2)', 3],
    ['ISERROR(1/0)', true],
    ['SUBSTITUTE("a-b-c","-","+",2)', 'a-b+c'],
    ['LEN(A9)', 0],
    ['RANK(A2,A1:A3)', 2],
    ['constructor(1)', '#NAME?'],
    ['IF(FALSE,1/0,5)', 5],
    ['MIN(A1:A3)', 1],
    ['SUM(LOG10(100),A1)', 3],
    ['SWITCH(A2,1,"a",2,"b")', 'b'],
    ['STDEV(A1:A3)', 1],
    ['WEEKDAY(C1)', 4],
  ]) {
    put('Z99', `=${f}`);
    e.reset();
    const v = e.value(0, 98, 25);
    assert.equal(v instanceof Err ? v.code : v, want, f);
  }
});

test('formulas follow cells that move', () => {
  assert.equal(moved('A1+$A1+A$1+$A$1+SUM(B2:C3)', 1, 1), 'B2+$A2+B$1+$A$1+SUM(C3:D4)');
  assert.equal(moved('A1', -1, 0), '#REF!');
  assert.equal(moved('"A1"&A1', 1, 0), '"A1"&A2');
  assert.equal(shifted('A5+SUM(A1:A9)+Other!A5', 'Main', 'Main', 'r', 2, 1), 'A6+SUM(A1:A10)+Other!A5');
  assert.equal(shifted('A5+A3+SUM(A3:A4)+SUM(A1:A3)', 'Main', 'Main', 'r', 2, -2), 'A3+#REF!+SUM(#REF!)+SUM(A1:A2)');
  assert.equal(renamed("Main!A1+'My Data'!B2", 'My Data', 'X'), 'Main!A1+X!B2');
});

test('a very long chain of formulas works', () => {
  const chain = new Map([['0,0', { v: 1 }]]);
  for (let r = 1; r < 20000; r++) chain.set(`${r},0`, { f: `A${r}+1` });
  assert.equal(engine([{ name: 'S', cells: chain }]).value(0, 19999, 0), 20000);
});

test('csv fields keep what matters', () => {
  assert.deepEqual(readRows('a,"b ""q"", c"\r\n"two\nlines",\n', ','), [['a', 'b "q", c'], ['two\nlines', '']]);
  assert.deepEqual(cellOf('007'), { v: '007' });
  assert.deepEqual(cellOf('1.50'), { v: 1.5, raw: '1.50' });
  assert.deepEqual(cellOf('=A1+1'), { f: 'A1+1' });
  assert.equal(cellOf(''), null);
});
