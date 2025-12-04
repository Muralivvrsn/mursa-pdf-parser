/**
 * Mursa PDF Parser - Text Extraction Module
 *
 * Extracts text from PDF pages by parsing content streams.
 * Handles:
 * - Text operators (Tj, TJ, ', ", etc.)
 * - Font encoding and mapping
 * - Text positioning (Td, TD, Tm, T*, etc.)
 * - ToUnicode CMap decoding
 */

import { Lexer, TokenType } from '../core/lexer.js';
import {
  PDFName,
  PDFString,
  PDFNumber,
  PDFArray,
  PDFReference,
  PDFStream,
} from '../core/objects.js';
import { FilterHandler } from '../filters/index.js';

/**
 * TextExtractor - extracts text from PDF pages
 */
export class TextExtractor {
  constructor(parser) {
    this.parser = parser;
    this.filterHandler = new FilterHandler();
    this.fontCache = new Map();
    this.toUnicodeCache = new Map();
  }

  /**
   * Extract all text from the PDF
   */
  extractAll() {
    const pages = this.parser.getPages();
    const results = [];

    for (let i = 0; i < pages.length; i++) {
      const pageText = this.extractFromPage(pages[i], i + 1);
      results.push(pageText);
    }

    return {
      text: results.map(r => r.text).join('\n\n'),
      pages: results,
    };
  }

  /**
   * Extract text from a single page
   */
  extractFromPage(page, pageNumber) {
    const contents = page.get('Contents');
    if (!contents) {
      return { pageNumber, text: '', items: [] };
    }

    // Get resources for font information
    const resources = this.parser.resolveReference(page.get('Resources'));
    const fontsRef = resources?.get?.('Font');
    // Fonts can be a direct dictionary or a reference - resolve it
    const fonts = this.parser.resolveReference(fontsRef);

    // Get content streams
    const streams = this.getContentStreams(contents);
    const items = [];

    // Text state
    const state = {
      font: null,
      fontSize: 12,
      charSpacing: 0,
      wordSpacing: 0,
      textMatrix: [1, 0, 0, 1, 0, 0],
      lineMatrix: [1, 0, 0, 1, 0, 0],
      x: 0,
      y: 0,
    };

    // Parse each content stream
    for (const stream of streams) {
      const data = this.decodeStream(stream);
      if (!data) continue;

      const text = new TextDecoder('latin1').decode(data);
      const parsed = this.parseContentStream(text, fonts, state);
      items.push(...parsed);
    }

    // Sort items by position (top to bottom, left to right)
    items.sort((a, b) => {
      const yDiff = b.y - a.y; // Higher y = earlier in document
      if (Math.abs(yDiff) > 5) return yDiff;
      return a.x - b.x;
    });

    // Build text with line breaks
    let fullText = '';
    let lastY = null;

    for (const item of items) {
      if (lastY !== null && Math.abs(item.y - lastY) > 5) {
        fullText += '\n';
      } else if (fullText.length > 0 && !fullText.endsWith(' ') && !fullText.endsWith('\n')) {
        fullText += ' ';
      }
      fullText += item.text;
      lastY = item.y;
    }

    return {
      pageNumber,
      text: fullText.trim(),
      items,
    };
  }

  /**
   * Get content streams from Contents entry
   */
  getContentStreams(contents) {
    const resolved = this.parser.resolveReference(contents);

    if (resolved instanceof PDFStream) {
      return [resolved];
    }

    if (resolved instanceof PDFArray) {
      return resolved.items.map(ref => this.parser.resolveReference(ref));
    }

    return [];
  }

  /**
   * Decode a stream using its filters
   */
  decodeStream(stream) {
    if (!(stream instanceof PDFStream)) return null;

    const filters = stream.filter;
    let data = stream.data;

    for (const filter of filters) {
      data = this.filterHandler.decode(filter, data, stream.decodeParms);
    }

    return data;
  }

  /**
   * Parse content stream and extract text items
   */
  parseContentStream(content, fonts, state) {
    const items = [];
    const operands = [];

    // Simple tokenizer for content stream
    const tokens = this.tokenizeContentStream(content);

    for (const token of tokens) {
      if (token.type === 'operator') {
        this.handleOperator(token.value, operands, fonts, state, items);
        operands.length = 0;
      } else {
        operands.push(token);
      }
    }

    return items;
  }

  /**
   * Tokenize content stream
   */
  tokenizeContentStream(content) {
    const tokens = [];
    let i = 0;

    while (i < content.length) {
      // Skip whitespace
      while (i < content.length && /\s/.test(content[i])) i++;
      if (i >= content.length) break;

      const ch = content[i];

      // Comment
      if (ch === '%') {
        while (i < content.length && content[i] !== '\n') i++;
        continue;
      }

      // Name
      if (ch === '/') {
        let name = '';
        i++;
        while (i < content.length && !/[\s\[\]<>(){}/%]/.test(content[i])) {
          name += content[i++];
        }
        tokens.push({ type: 'name', value: name });
        continue;
      }

      // String literal
      if (ch === '(') {
        let str = '';
        let depth = 1;
        i++;
        while (i < content.length && depth > 0) {
          if (content[i] === '\\') {
            i++;
            if (i < content.length) {
              const esc = content[i];
              switch (esc) {
                case 'n': str += '\n'; break;
                case 'r': str += '\r'; break;
                case 't': str += '\t'; break;
                case 'b': str += '\b'; break;
                case 'f': str += '\f'; break;
                case '(': str += '('; break;
                case ')': str += ')'; break;
                case '\\': str += '\\'; break;
                default:
                  if (/[0-7]/.test(esc)) {
                    let octal = esc;
                    while (i + 1 < content.length && /[0-7]/.test(content[i + 1]) && octal.length < 3) {
                      octal += content[++i];
                    }
                    str += String.fromCharCode(parseInt(octal, 8));
                  } else {
                    str += esc;
                  }
              }
              i++;
            }
          } else if (content[i] === '(') {
            depth++;
            str += content[i++];
          } else if (content[i] === ')') {
            depth--;
            if (depth > 0) str += content[i];
            i++;
          } else {
            str += content[i++];
          }
        }
        tokens.push({ type: 'string', value: str });
        continue;
      }

      // Hex string
      if (ch === '<') {
        if (content[i + 1] === '<') {
          // Dictionary - skip for now
          let depth = 1;
          i += 2;
          while (i < content.length && depth > 0) {
            if (content[i] === '<' && content[i + 1] === '<') { depth++; i += 2; }
            else if (content[i] === '>' && content[i + 1] === '>') { depth--; i += 2; }
            else i++;
          }
          continue;
        }

        let hex = '';
        i++;
        while (i < content.length && content[i] !== '>') {
          if (!/\s/.test(content[i])) hex += content[i];
          i++;
        }
        i++; // skip >

        // Convert hex to string
        if (hex.length % 2) hex += '0';
        let str = '';
        for (let j = 0; j < hex.length; j += 2) {
          str += String.fromCharCode(parseInt(hex.substr(j, 2), 16));
        }
        tokens.push({ type: 'hexstring', value: str });
        continue;
      }

      // Array
      if (ch === '[') {
        const arr = [];
        i++;
        let arrContent = '';
        let depth = 1;
        while (i < content.length && depth > 0) {
          if (content[i] === '[') depth++;
          else if (content[i] === ']') depth--;
          if (depth > 0) arrContent += content[i];
          i++;
        }
        // Recursively tokenize array content
        const arrTokens = this.tokenizeContentStream(arrContent);
        tokens.push({ type: 'array', value: arrTokens });
        continue;
      }

      // Number
      if (/[-+.\d]/.test(ch)) {
        let num = '';
        while (i < content.length && /[-+.\d]/.test(content[i])) {
          num += content[i++];
        }
        tokens.push({ type: 'number', value: parseFloat(num) });
        continue;
      }

      // Operator or keyword
      if (/[a-zA-Z*']/.test(ch)) {
        let op = '';
        while (i < content.length && /[a-zA-Z*'"]/.test(content[i])) {
          op += content[i++];
        }

        if (op === 'true') tokens.push({ type: 'boolean', value: true });
        else if (op === 'false') tokens.push({ type: 'boolean', value: false });
        else if (op === 'null') tokens.push({ type: 'null', value: null });
        else tokens.push({ type: 'operator', value: op });
        continue;
      }

      // Unknown character, skip
      i++;
    }

    return tokens;
  }

  /**
   * Handle content stream operators
   */
  handleOperator(op, operands, fonts, state, items) {
    switch (op) {
      // Text state operators
      case 'Tf': // Set font
        if (operands.length >= 2) {
          const fontName = operands[0].value;
          const fontSize = operands[1].value;
          state.font = this.getFont(fontName, fonts);
          state.fontSize = fontSize;
        }
        break;

      case 'Tc': // Character spacing
        if (operands.length >= 1) {
          state.charSpacing = operands[0].value;
        }
        break;

      case 'Tw': // Word spacing
        if (operands.length >= 1) {
          state.wordSpacing = operands[0].value;
        }
        break;

      // Text positioning operators
      case 'Td': // Move text position
        if (operands.length >= 2) {
          state.x += operands[0].value;
          state.y += operands[1].value;
        }
        break;

      case 'TD': // Move and set leading
        if (operands.length >= 2) {
          state.x += operands[0].value;
          state.y += operands[1].value;
        }
        break;

      case 'Tm': // Set text matrix
        if (operands.length >= 6) {
          state.textMatrix = operands.slice(0, 6).map(o => o.value);
          state.x = state.textMatrix[4];
          state.y = state.textMatrix[5];
        }
        break;

      case 'T*': // Move to start of next line
        state.y -= state.fontSize * 1.2; // Approximate leading
        state.x = state.lineMatrix?.[4] || 0;
        break;

      case 'BT': // Begin text object
        state.textMatrix = [1, 0, 0, 1, 0, 0];
        state.x = 0;
        state.y = 0;
        break;

      case 'ET': // End text object
        break;

      // Text showing operators
      case 'Tj': // Show string
        if (operands.length >= 1) {
          const text = this.decodeText(operands[0].value, state.font);
          if (text) {
            items.push({
              text,
              x: state.x,
              y: state.y,
              fontSize: state.fontSize,
              font: state.font?.name || 'unknown',
            });
          }
        }
        break;

      case 'TJ': // Show strings with positioning
        if (operands.length >= 1 && operands[0].type === 'array') {
          let text = '';
          for (const item of operands[0].value) {
            if (item.type === 'string' || item.type === 'hexstring') {
              text += this.decodeText(item.value, state.font);
            } else if (item.type === 'number' && Math.abs(item.value) > 100) {
              // Large negative number indicates space
              text += ' ';
            }
          }
          if (text) {
            items.push({
              text,
              x: state.x,
              y: state.y,
              fontSize: state.fontSize,
              font: state.font?.name || 'unknown',
            });
          }
        }
        break;

      case "'": // Move to next line and show string
        state.y -= state.fontSize * 1.2;
        if (operands.length >= 1) {
          const text = this.decodeText(operands[0].value, state.font);
          if (text) {
            items.push({
              text,
              x: state.x,
              y: state.y,
              fontSize: state.fontSize,
              font: state.font?.name || 'unknown',
            });
          }
        }
        break;

      case '"': // Set spacing, move, and show string
        if (operands.length >= 3) {
          state.wordSpacing = operands[0].value;
          state.charSpacing = operands[1].value;
          state.y -= state.fontSize * 1.2;
          const text = this.decodeText(operands[2].value, state.font);
          if (text) {
            items.push({
              text,
              x: state.x,
              y: state.y,
              fontSize: state.fontSize,
              font: state.font?.name || 'unknown',
            });
          }
        }
        break;
    }
  }

  /**
   * Get font information
   */
  getFont(fontName, fonts) {
    if (!fonts) return null;

    const cacheKey = fontName;
    if (this.fontCache.has(cacheKey)) {
      return this.fontCache.get(cacheKey);
    }

    const fontRef = fonts.get?.(fontName);
    if (!fontRef) return null;

    const fontDict = this.parser.resolveReference(fontRef);
    if (!fontDict) return null;

    const font = {
      name: fontName,
      subtype: fontDict.get?.('Subtype')?.name,
      baseFont: fontDict.get?.('BaseFont')?.name,
      encoding: this.getEncoding(fontDict),
      toUnicode: this.getToUnicode(fontDict),
    };

    this.fontCache.set(cacheKey, font);
    return font;
  }

  /**
   * Get font encoding
   */
  getEncoding(fontDict) {
    const encoding = fontDict.get?.('Encoding');
    if (!encoding) return null;

    if (encoding instanceof PDFName) {
      return { name: encoding.name };
    }

    const resolved = this.parser.resolveReference(encoding);
    if (resolved?.get) {
      return {
        baseEncoding: resolved.get('BaseEncoding')?.name,
        differences: this.parseDifferences(resolved.get('Differences')),
      };
    }

    return null;
  }

  /**
   * Parse encoding differences array
   */
  parseDifferences(diffArray) {
    if (!diffArray?.items) return {};

    const diff = {};
    let code = 0;

    for (const item of diffArray.items) {
      if (item instanceof PDFNumber) {
        code = item.value;
      } else if (item instanceof PDFName) {
        diff[code] = item.name;
        code++;
      }
    }

    return diff;
  }

  /**
   * Get ToUnicode CMap for character mapping
   */
  getToUnicode(fontDict) {
    const toUnicodeRef = fontDict.get?.('ToUnicode');
    if (!toUnicodeRef) return null;

    const stream = this.parser.resolveReference(toUnicodeRef);
    if (!(stream instanceof PDFStream)) return null;

    const data = this.decodeStream(stream);
    if (!data) return null;

    const cmapText = new TextDecoder('latin1').decode(data);
    return this.parseCMap(cmapText);
  }

  /**
   * Parse CMap for ToUnicode mapping
   */
  parseCMap(cmapText) {
    const mapping = {};

    // Parse bfchar mappings: <src> <dst>
    const bfcharRegex = /beginbfchar\s*([\s\S]*?)\s*endbfchar/g;
    let match;

    while ((match = bfcharRegex.exec(cmapText)) !== null) {
      const pairs = match[1].match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g) || [];
      for (const pair of pairs) {
        const [, src, dst] = pair.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/);
        const srcCode = parseInt(src, 16);
        const dstCode = parseInt(dst, 16);

        if (dst.length <= 4) {
          mapping[srcCode] = String.fromCharCode(dstCode);
        } else {
          // Multi-byte Unicode
          let str = '';
          for (let i = 0; i < dst.length; i += 4) {
            str += String.fromCharCode(parseInt(dst.substr(i, 4), 16));
          }
          mapping[srcCode] = str;
        }
      }
    }

    // Parse bfrange mappings: <start> <end> <dst>
    const bfrangeRegex = /beginbfrange\s*([\s\S]*?)\s*endbfrange/g;

    while ((match = bfrangeRegex.exec(cmapText)) !== null) {
      const lines = match[1].trim().split('\n');
      for (const line of lines) {
        const rangeMatch = line.match(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/);
        if (rangeMatch) {
          const start = parseInt(rangeMatch[1], 16);
          const end = parseInt(rangeMatch[2], 16);
          let dst = parseInt(rangeMatch[3], 16);

          for (let i = start; i <= end; i++) {
            mapping[i] = String.fromCharCode(dst++);
          }
        }
      }
    }

    return mapping;
  }

  /**
   * Decode text using font encoding
   */
  decodeText(rawText, font) {
    if (!rawText) return '';

    // If we have a ToUnicode mapping, use it
    if (font?.toUnicode) {
      let result = '';
      for (let i = 0; i < rawText.length; i++) {
        const code = rawText.charCodeAt(i);

        // Try 2-byte lookup first for CID fonts
        if (i + 1 < rawText.length) {
          const twoByteCode = (code << 8) | rawText.charCodeAt(i + 1);
          if (font.toUnicode[twoByteCode]) {
            result += font.toUnicode[twoByteCode];
            i++; // Skip next byte
            continue;
          }
        }

        // Single byte lookup
        if (font.toUnicode[code]) {
          result += font.toUnicode[code];
        } else {
          result += rawText[i];
        }
      }
      return result;
    }

    // Standard encodings
    if (font?.encoding?.name) {
      return this.applyStandardEncoding(rawText, font.encoding.name);
    }

    // Use differences if available
    if (font?.encoding?.differences) {
      let result = '';
      for (let i = 0; i < rawText.length; i++) {
        const code = rawText.charCodeAt(i);
        const glyphName = font.encoding.differences[code];
        if (glyphName) {
          result += this.glyphNameToChar(glyphName);
        } else {
          result += rawText[i];
        }
      }
      return result;
    }

    // Default: return as-is (works for ASCII)
    return rawText;
  }

  /**
   * Apply standard encoding
   */
  applyStandardEncoding(text, encodingName) {
    // For most standard encodings, the basic ASCII range is the same
    // More complete implementation would handle WinAnsi, MacRoman, etc.
    return text;
  }

  /**
   * Convert glyph name to character
   */
  glyphNameToChar(name) {
    // Common glyph name mappings
    const glyphMap = {
      space: ' ',
      period: '.',
      comma: ',',
      colon: ':',
      semicolon: ';',
      hyphen: '-',
      minus: '-',
      plus: '+',
      equal: '=',
      parenleft: '(',
      parenright: ')',
      bracketleft: '[',
      bracketright: ']',
      braceleft: '{',
      braceright: '}',
      slash: '/',
      backslash: '\\',
      quotesingle: "'",
      quotedbl: '"',
      ampersand: '&',
      at: '@',
      numbersign: '#',
      dollar: '$',
      percent: '%',
      asterisk: '*',
      question: '?',
      exclam: '!',
      underscore: '_',
      // Add more as needed
    };

    if (glyphMap[name]) return glyphMap[name];

    // Try uniXXXX format
    const uniMatch = name.match(/^uni([0-9A-Fa-f]{4})$/);
    if (uniMatch) {
      return String.fromCharCode(parseInt(uniMatch[1], 16));
    }

    // Single character glyph names (a, b, c, A, B, C, zero, one, etc.)
    if (name.length === 1) return name;

    // Number names
    const numbers = {
      zero: '0', one: '1', two: '2', three: '3', four: '4',
      five: '5', six: '6', seven: '7', eight: '8', nine: '9',
    };
    if (numbers[name]) return numbers[name];

    // Default: return the glyph name (might be wrong but better than nothing)
    return name.length === 1 ? name : '';
  }
}

export default TextExtractor;
