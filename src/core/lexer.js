/**
 * Mursa PDF Parser - Lexer/Tokenizer
 *
 * The lexer converts raw PDF bytes into tokens that the parser can understand.
 * PDF tokens include: numbers, strings, names, arrays, dictionaries, streams, etc.
 */

// Token types
export const TokenType = {
  // Literals
  NUMBER: 'NUMBER',
  STRING: 'STRING',         // (text) or <hex>
  NAME: 'NAME',             // /Name
  BOOLEAN: 'BOOLEAN',       // true/false
  NULL: 'NULL',             // null

  // Structural
  ARRAY_START: 'ARRAY_START',     // [
  ARRAY_END: 'ARRAY_END',         // ]
  DICT_START: 'DICT_START',       // <<
  DICT_END: 'DICT_END',           // >>

  // Objects
  OBJ: 'OBJ',               // obj
  ENDOBJ: 'ENDOBJ',         // endobj
  STREAM: 'STREAM',         // stream
  ENDSTREAM: 'ENDSTREAM',   // endstream

  // References
  REF: 'REF',               // R (indirect reference)

  // Cross-reference
  XREF: 'XREF',             // xref
  TRAILER: 'TRAILER',       // trailer
  STARTXREF: 'STARTXREF',   // startxref

  // Operators (for content streams)
  OPERATOR: 'OPERATOR',

  // Special
  EOF: 'EOF',
  COMMENT: 'COMMENT',
};

/**
 * Token class representing a single PDF token
 */
export class Token {
  constructor(type, value, position) {
    this.type = type;
    this.value = value;
    this.position = position;
  }

  toString() {
    return `Token(${this.type}, ${JSON.stringify(this.value)}, pos=${this.position})`;
  }
}

/**
 * Lexer class - tokenizes PDF content
 */
export class Lexer {
  constructor(buffer) {
    // Accept Buffer or Uint8Array
    this.buffer = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    this.position = 0;
    this.length = this.buffer.length;
  }

  /**
   * Check if we've reached end of buffer
   */
  isEOF() {
    return this.position >= this.length;
  }

  /**
   * Get current byte without advancing
   */
  peek(offset = 0) {
    const pos = this.position + offset;
    return pos < this.length ? this.buffer[pos] : -1;
  }

  /**
   * Get current byte and advance position
   */
  read() {
    return this.position < this.length ? this.buffer[this.position++] : -1;
  }

  /**
   * Read multiple bytes as string
   */
  readString(length) {
    const bytes = this.buffer.slice(this.position, this.position + length);
    this.position += length;
    return new TextDecoder('latin1').decode(bytes);
  }

  /**
   * Skip whitespace and comments
   */
  skipWhitespace() {
    while (!this.isEOF()) {
      const ch = this.peek();

      // Whitespace characters: space, tab, newline, carriage return, form feed, null
      if (ch === 0x20 || ch === 0x09 || ch === 0x0A || ch === 0x0D || ch === 0x0C || ch === 0x00) {
        this.position++;
        continue;
      }

      // Comment: % ... until end of line
      if (ch === 0x25) { // %
        this.position++;
        while (!this.isEOF()) {
          const c = this.read();
          if (c === 0x0A || c === 0x0D) break;
        }
        continue;
      }

      break;
    }
  }

  /**
   * Check if character is a delimiter
   */
  isDelimiter(ch) {
    return ch === 0x28 || ch === 0x29 || // ( )
           ch === 0x3C || ch === 0x3E || // < >
           ch === 0x5B || ch === 0x5D || // [ ]
           ch === 0x7B || ch === 0x7D || // { }
           ch === 0x2F ||                // /
           ch === 0x25;                  // %
  }

  /**
   * Check if character is whitespace
   */
  isWhitespace(ch) {
    return ch === 0x20 || ch === 0x09 || ch === 0x0A ||
           ch === 0x0D || ch === 0x0C || ch === 0x00;
  }

  /**
   * Read a keyword or operator
   */
  readKeyword() {
    const startPos = this.position;
    let result = '';

    while (!this.isEOF()) {
      const ch = this.peek();
      if (this.isWhitespace(ch) || this.isDelimiter(ch)) break;
      result += String.fromCharCode(this.read());
    }

    // Map keywords to token types
    switch (result) {
      case 'true':
        return new Token(TokenType.BOOLEAN, true, startPos);
      case 'false':
        return new Token(TokenType.BOOLEAN, false, startPos);
      case 'null':
        return new Token(TokenType.NULL, null, startPos);
      case 'obj':
        return new Token(TokenType.OBJ, 'obj', startPos);
      case 'endobj':
        return new Token(TokenType.ENDOBJ, 'endobj', startPos);
      case 'stream':
        return new Token(TokenType.STREAM, 'stream', startPos);
      case 'endstream':
        return new Token(TokenType.ENDSTREAM, 'endstream', startPos);
      case 'R':
        return new Token(TokenType.REF, 'R', startPos);
      case 'xref':
        return new Token(TokenType.XREF, 'xref', startPos);
      case 'trailer':
        return new Token(TokenType.TRAILER, 'trailer', startPos);
      case 'startxref':
        return new Token(TokenType.STARTXREF, 'startxref', startPos);
      default:
        return new Token(TokenType.OPERATOR, result, startPos);
    }
  }

  /**
   * Read a number (integer or real)
   */
  readNumber() {
    const startPos = this.position;
    let str = '';

    // Optional sign
    if (this.peek() === 0x2B || this.peek() === 0x2D) { // + or -
      str += String.fromCharCode(this.read());
    }

    // Digits and decimal point
    while (!this.isEOF()) {
      const ch = this.peek();
      if ((ch >= 0x30 && ch <= 0x39) || ch === 0x2E) { // 0-9 or .
        str += String.fromCharCode(this.read());
      } else {
        break;
      }
    }

    const value = str.includes('.') ? parseFloat(str) : parseInt(str, 10);
    return new Token(TokenType.NUMBER, value, startPos);
  }

  /**
   * Read a literal string (...)
   */
  readLiteralString() {
    const startPos = this.position;
    this.read(); // consume opening (

    let result = '';
    let depth = 1;

    while (!this.isEOF() && depth > 0) {
      const ch = this.read();

      if (ch === 0x28) { // (
        depth++;
        result += '(';
      } else if (ch === 0x29) { // )
        depth--;
        if (depth > 0) result += ')';
      } else if (ch === 0x5C) { // backslash - escape sequence
        const next = this.read();
        switch (next) {
          case 0x6E: result += '\n'; break;  // \n
          case 0x72: result += '\r'; break;  // \r
          case 0x74: result += '\t'; break;  // \t
          case 0x62: result += '\b'; break;  // \b
          case 0x66: result += '\f'; break;  // \f
          case 0x28: result += '('; break;   // \(
          case 0x29: result += ')'; break;   // \)
          case 0x5C: result += '\\'; break;  // \\
          case 0x0A: break; // line continuation
          case 0x0D:
            if (this.peek() === 0x0A) this.read();
            break;
          default:
            // Octal escape
            if (next >= 0x30 && next <= 0x37) {
              let octal = String.fromCharCode(next);
              for (let i = 0; i < 2 && this.peek() >= 0x30 && this.peek() <= 0x37; i++) {
                octal += String.fromCharCode(this.read());
              }
              result += String.fromCharCode(parseInt(octal, 8));
            } else {
              result += String.fromCharCode(next);
            }
        }
      } else {
        result += String.fromCharCode(ch);
      }
    }

    return new Token(TokenType.STRING, result, startPos);
  }

  /**
   * Read a hex string <...>
   */
  readHexString() {
    const startPos = this.position;
    this.read(); // consume <

    let hex = '';

    while (!this.isEOF()) {
      const ch = this.read();
      if (ch === 0x3E) break; // >

      // Skip whitespace in hex strings
      if (this.isWhitespace(ch)) continue;

      hex += String.fromCharCode(ch);
    }

    // Pad with 0 if odd length
    if (hex.length % 2 !== 0) hex += '0';

    // Convert hex to string
    let result = '';
    for (let i = 0; i < hex.length; i += 2) {
      result += String.fromCharCode(parseInt(hex.substr(i, 2), 16));
    }

    return new Token(TokenType.STRING, result, startPos);
  }

  /**
   * Read a name object /...
   */
  readName() {
    const startPos = this.position;
    this.read(); // consume /

    let name = '';

    while (!this.isEOF()) {
      const ch = this.peek();
      if (this.isWhitespace(ch) || this.isDelimiter(ch)) break;

      this.read();

      // Handle # escape sequences
      if (ch === 0x23) { // #
        const hex = String.fromCharCode(this.read()) + String.fromCharCode(this.read());
        name += String.fromCharCode(parseInt(hex, 16));
      } else {
        name += String.fromCharCode(ch);
      }
    }

    return new Token(TokenType.NAME, name, startPos);
  }

  /**
   * Get the next token
   */
  nextToken() {
    this.skipWhitespace();

    if (this.isEOF()) {
      return new Token(TokenType.EOF, null, this.position);
    }

    const startPos = this.position;
    const ch = this.peek();

    // Dictionary start/end or hex string
    if (ch === 0x3C) { // <
      if (this.peek(1) === 0x3C) { // <<
        this.position += 2;
        return new Token(TokenType.DICT_START, '<<', startPos);
      }
      return this.readHexString();
    }

    if (ch === 0x3E) { // >
      if (this.peek(1) === 0x3E) { // >>
        this.position += 2;
        return new Token(TokenType.DICT_END, '>>', startPos);
      }
      this.read();
      return new Token(TokenType.OPERATOR, '>', startPos);
    }

    // Array
    if (ch === 0x5B) { // [
      this.read();
      return new Token(TokenType.ARRAY_START, '[', startPos);
    }

    if (ch === 0x5D) { // ]
      this.read();
      return new Token(TokenType.ARRAY_END, ']', startPos);
    }

    // Literal string
    if (ch === 0x28) { // (
      return this.readLiteralString();
    }

    // Name
    if (ch === 0x2F) { // /
      return this.readName();
    }

    // Number
    if ((ch >= 0x30 && ch <= 0x39) || ch === 0x2D || ch === 0x2B || ch === 0x2E) {
      return this.readNumber();
    }

    // Keyword or operator
    return this.readKeyword();
  }

  /**
   * Peek at the next token without consuming it
   */
  peekToken() {
    const savedPos = this.position;
    const token = this.nextToken();
    this.position = savedPos;
    return token;
  }

  /**
   * Seek to a specific position
   */
  seek(position) {
    this.position = position;
  }

  /**
   * Get all tokens (useful for debugging)
   */
  tokenize() {
    const tokens = [];
    while (true) {
      const token = this.nextToken();
      tokens.push(token);
      if (token.type === TokenType.EOF) break;
    }
    return tokens;
  }
}

export default Lexer;
