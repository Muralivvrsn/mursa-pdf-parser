/**
 * Mursa PDF Parser - Tests
 *
 * Basic tests for the PDF parser functionality
 */

import { Lexer, TokenType } from '../src/core/lexer.js';
import { PDFParser } from '../src/core/parser.js';
import { FilterHandler } from '../src/filters/index.js';
import pako from 'pako';
import {
  PDFName,
  PDFString,
  PDFNumber,
  PDFArray,
  PDFDictionary,
} from '../src/core/objects.js';

// Test helpers
let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`✗ ${name}`);
    console.error(`  Error: ${err.message}`);
    failed++;
  }
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message || 'Assertion failed');
  }
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(message || `Expected ${expected}, got ${actual}`);
  }
}

// ============================================================
// Lexer Tests
// ============================================================
console.log('\n--- Lexer Tests ---\n');

test('Lexer: tokenize number', () => {
  const lexer = new Lexer(Buffer.from('123'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.NUMBER);
  assertEqual(token.value, 123);
});

test('Lexer: tokenize negative number', () => {
  const lexer = new Lexer(Buffer.from('-42'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.NUMBER);
  assertEqual(token.value, -42);
});

test('Lexer: tokenize real number', () => {
  const lexer = new Lexer(Buffer.from('3.14'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.NUMBER);
  assertEqual(token.value, 3.14);
});

test('Lexer: tokenize name', () => {
  const lexer = new Lexer(Buffer.from('/Name'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.NAME);
  assertEqual(token.value, 'Name');
});

test('Lexer: tokenize literal string', () => {
  const lexer = new Lexer(Buffer.from('(Hello World)'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.STRING);
  assertEqual(token.value, 'Hello World');
});

test('Lexer: tokenize hex string', () => {
  const lexer = new Lexer(Buffer.from('<48656C6C6F>'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.STRING);
  assertEqual(token.value, 'Hello');
});

test('Lexer: tokenize array', () => {
  const lexer = new Lexer(Buffer.from('[1 2 3]'));
  const t1 = lexer.nextToken();
  assertEqual(t1.type, TokenType.ARRAY_START);
  const t2 = lexer.nextToken();
  assertEqual(t2.type, TokenType.NUMBER);
  assertEqual(t2.value, 1);
});

test('Lexer: tokenize dictionary start/end', () => {
  const lexer = new Lexer(Buffer.from('<< /Key /Value >>'));
  const t1 = lexer.nextToken();
  assertEqual(t1.type, TokenType.DICT_START);
  const t2 = lexer.nextToken();
  assertEqual(t2.type, TokenType.NAME);
  assertEqual(t2.value, 'Key');
});

test('Lexer: tokenize boolean true', () => {
  const lexer = new Lexer(Buffer.from('true'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.BOOLEAN);
  assertEqual(token.value, true);
});

test('Lexer: tokenize boolean false', () => {
  const lexer = new Lexer(Buffer.from('false'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.BOOLEAN);
  assertEqual(token.value, false);
});

test('Lexer: tokenize null', () => {
  const lexer = new Lexer(Buffer.from('null'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.NULL);
});

test('Lexer: skip comments', () => {
  const lexer = new Lexer(Buffer.from('% comment\n123'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.NUMBER);
  assertEqual(token.value, 123);
});

test('Lexer: nested parentheses in string', () => {
  const lexer = new Lexer(Buffer.from('(Hello (World))'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.STRING);
  assertEqual(token.value, 'Hello (World)');
});

test('Lexer: escape sequences in string', () => {
  const lexer = new Lexer(Buffer.from('(Line1\\nLine2)'));
  const token = lexer.nextToken();
  assertEqual(token.type, TokenType.STRING);
  assertEqual(token.value, 'Line1\nLine2');
});

// ============================================================
// Filter Tests
// ============================================================
console.log('\n--- Filter Tests ---\n');

test('FilterHandler: ASCIIHexDecode', () => {
  const handler = new FilterHandler();
  const input = Buffer.from('48656C6C6F>');
  const result = handler.decode('ASCIIHexDecode', input);
  const str = new TextDecoder('latin1').decode(result);
  assertEqual(str, 'Hello');
});

test('FilterHandler: ASCII85Decode', () => {
  const handler = new FilterHandler();
  // "Hello" in ASCII85 is "87cURD]j"
  const input = Buffer.from('87cURD]j~>');
  const result = handler.decode('ASCII85Decode', input);
  const str = new TextDecoder('latin1').decode(result);
  assertEqual(str.trim(), 'Hello');
});

test('FilterHandler: RunLengthDecode literal', () => {
  const handler = new FilterHandler();
  // 2 literal bytes followed by EOD
  const input = new Uint8Array([1, 65, 66, 128]);
  const result = handler.decode('RunLengthDecode', input);
  assertEqual(result[0], 65);
  assertEqual(result[1], 66);
});

test('FilterHandler: RunLengthDecode repeat', () => {
  const handler = new FilterHandler();
  // Repeat 'A' 3 times (257-254=3) followed by EOD
  const input = new Uint8Array([254, 65, 128]);
  const result = handler.decode('RunLengthDecode', input);
  assertEqual(result.length, 3);
  assertEqual(result[0], 65);
  assertEqual(result[1], 65);
  assertEqual(result[2], 65);
});

test('FilterHandler: FlateDecode', () => {
  const handler = new FilterHandler();
  // "Hello" compressed with zlib
  const input = pako.deflate(Buffer.from('Hello'));
  const result = handler.decode('FlateDecode', input);
  const str = new TextDecoder('latin1').decode(result);
  assertEqual(str, 'Hello');
});

// ============================================================
// Object Tests
// ============================================================
console.log('\n--- Object Tests ---\n');

test('PDFName: equality', () => {
  const n1 = new PDFName('Test');
  const n2 = new PDFName('Test');
  const n3 = new PDFName('Other');
  assert(n1.equals(n2), 'Same names should be equal');
  assert(!n1.equals(n3), 'Different names should not be equal');
});

test('PDFString: toUnicode with BOM', () => {
  // UTF-16BE BOM + "Hi"
  const bom = String.fromCharCode(0xFE, 0xFF);
  const content = String.fromCharCode(0x00, 0x48, 0x00, 0x69);
  const str = new PDFString(bom + content);
  assertEqual(str.toUnicode(), 'Hi');
});

test('PDFArray: operations', () => {
  const arr = new PDFArray([new PDFNumber(1), new PDFNumber(2)]);
  assertEqual(arr.length, 2);
  assertEqual(arr.get(0).value, 1);
  arr.push(new PDFNumber(3));
  assertEqual(arr.length, 3);
});

test('PDFDictionary: operations', () => {
  const dict = new PDFDictionary({
    Type: new PDFName('Page'),
    Count: new PDFNumber(5),
  });
  assert(dict.has('Type'), 'Should have Type');
  assertEqual(dict.get('Type').name, 'Page');
  assertEqual(dict.get('Count').value, 5);
});

// ============================================================
// Integration Tests (with minimal PDF)
// ============================================================
console.log('\n--- Integration Tests ---\n');

test('Parse minimal PDF structure', () => {
  // Minimal valid PDF - byte offsets must be accurate
  const minimalPdf =
`%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [] /Count 0 >>
endobj
xref
0 3
0000000000 65535 f
0000000009 00000 n
0000000058 00000 n
trailer
<< /Size 3 /Root 1 0 R >>
startxref
110
%%EOF`;

  const parser = new PDFParser(Buffer.from(minimalPdf));
  parser.parse();

  assertEqual(parser.version, '1.4');
  assert(parser.trailer !== null, 'Trailer should be parsed');

  const catalog = parser.getCatalog();
  assertEqual(catalog.get('Type').name, 'Catalog');
});

// ============================================================
// Summary
// ============================================================
console.log('\n' + '='.repeat(40));
console.log(`Tests: ${passed + failed} total, ${passed} passed, ${failed} failed`);
console.log('='.repeat(40) + '\n');

if (failed > 0) {
  process.exit(1);
}
