/**
 * Mursa PDF Parser - Core Parser
 *
 * The parser builds PDF objects from tokens produced by the lexer.
 * It handles:
 * - Object parsing (numbers, strings, arrays, dictionaries, streams)
 * - Cross-reference table parsing
 * - Trailer parsing
 * - Object resolution
 */

import { Lexer, TokenType } from './lexer.js';
import {
  PDFName,
  PDFString,
  PDFNumber,
  PDFBoolean,
  PDFNull,
  PDFArray,
  PDFDictionary,
  PDFStream,
  PDFReference,
  PDFIndirectObject,
} from './objects.js';

/**
 * Main PDF Parser class
 */
export class PDFParser {
  constructor(buffer) {
    this.buffer = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    this.lexer = new Lexer(this.buffer);
    this.xref = {};           // Object number -> { offset, generation, inUse }
    this.trailer = null;      // Trailer dictionary
    this.objects = {};        // Cached parsed objects
    this.version = null;      // PDF version
  }

  /**
   * Parse the PDF document
   */
  parse() {
    this.parseHeader();
    this.parseXRefAndTrailer();
    return this;
  }

  /**
   * Parse PDF header to get version
   */
  parseHeader() {
    // PDF header is typically: %PDF-1.x
    const headerStr = new TextDecoder('latin1').decode(this.buffer.slice(0, 20));
    const match = headerStr.match(/%PDF-(\d+\.\d+)/);
    if (match) {
      this.version = match[1];
    } else {
      throw new Error('Invalid PDF: Header not found');
    }
  }

  /**
   * Find startxref position from end of file
   */
  findStartXRef() {
    // Search backwards from end of file for "startxref"
    const searchRange = Math.min(1024, this.buffer.length);
    const endBytes = this.buffer.slice(-searchRange);
    const endStr = new TextDecoder('latin1').decode(endBytes);

    const match = endStr.match(/startxref\s*(\d+)/);
    if (!match) {
      throw new Error('Invalid PDF: startxref not found');
    }

    return parseInt(match[1], 10);
  }

  /**
   * Parse cross-reference table and trailer
   */
  parseXRefAndTrailer() {
    const startxref = this.findStartXRef();
    this.lexer.seek(startxref);

    // Check if it's a traditional xref table or xref stream
    const token = this.lexer.nextToken();

    if (token.type === TokenType.XREF) {
      this.parseTraditionalXRef();
    } else if (token.type === TokenType.NUMBER) {
      // XRef stream (PDF 1.5+)
      this.lexer.seek(startxref);
      this.parseXRefStream();
    } else {
      throw new Error('Invalid PDF: Expected xref or xref stream');
    }
  }

  /**
   * Parse traditional xref table
   */
  parseTraditionalXRef() {
    // Parse xref sections
    while (true) {
      this.lexer.skipWhitespace();
      const token = this.lexer.peekToken();

      if (token.type === TokenType.TRAILER) {
        break;
      }

      // Read subsection: first_obj_num count
      const firstObjNum = this.lexer.nextToken().value;
      const count = this.lexer.nextToken().value;

      // Read entries
      for (let i = 0; i < count; i++) {
        const objNum = firstObjNum + i;
        const offset = this.lexer.nextToken().value;
        const generation = this.lexer.nextToken().value;
        const flag = this.lexer.nextToken().value; // 'n' or 'f'

        if (flag === 'n') {
          this.xref[objNum] = {
            offset,
            generation,
            inUse: true,
          };
        }
      }
    }

    // Parse trailer
    this.lexer.nextToken(); // consume 'trailer'
    this.trailer = this.parseObject();

    // Handle Prev pointer for incremental updates
    if (this.trailer.has('Prev')) {
      const prevOffset = this.trailer.get('Prev').value;
      this.lexer.seek(prevOffset);
      this.lexer.nextToken(); // consume 'xref'
      this.parseTraditionalXRef();
    }
  }

  /**
   * Parse XRef stream (PDF 1.5+)
   */
  parseXRefStream() {
    const indirectObj = this.parseIndirectObject();
    const stream = indirectObj.value;

    if (!(stream instanceof PDFStream)) {
      throw new Error('Invalid xref stream');
    }

    this.trailer = stream.dictionary;

    // Decode stream data
    const data = stream.getDecodedData({
      decode: (name, data) => {
        if (name === 'FlateDecode') {
          const pako = require('pako');
          return pako.inflate(data);
        }
        return data;
      }
    });

    // Parse W array to get field widths
    const W = stream.dictionary.get('W');
    const widths = W.items.map(n => n.value);

    // Parse Size and Index
    const size = stream.dictionary.get('Size').value;
    const indexArray = stream.dictionary.get('Index');
    const index = indexArray
      ? indexArray.items.map(n => n.value)
      : [0, size];

    // Parse entries
    let dataOffset = 0;
    for (let i = 0; i < index.length; i += 2) {
      const firstObjNum = index[i];
      const count = index[i + 1];

      for (let j = 0; j < count; j++) {
        const objNum = firstObjNum + j;
        const fields = [];

        for (const w of widths) {
          let value = 0;
          for (let k = 0; k < w; k++) {
            value = (value << 8) | data[dataOffset++];
          }
          fields.push(value);
        }

        // Type 0: free, Type 1: uncompressed, Type 2: compressed in object stream
        const type = widths[0] === 0 ? 1 : fields[0];

        if (type === 1) {
          this.xref[objNum] = {
            offset: fields[1],
            generation: fields[2] || 0,
            inUse: true,
          };
        } else if (type === 2) {
          this.xref[objNum] = {
            streamObjNum: fields[1],
            indexInStream: fields[2],
            inUse: true,
            compressed: true,
          };
        }
      }
    }

    // Handle Prev pointer
    if (this.trailer.has('Prev')) {
      const prevOffset = this.trailer.get('Prev').value;
      this.lexer.seek(prevOffset);
      this.parseXRefAndTrailer();
    }
  }

  /**
   * Parse any PDF object
   */
  parseObject() {
    const token = this.lexer.nextToken();

    switch (token.type) {
      case TokenType.NUMBER:
        // Could be a number or start of indirect reference (n m R)
        return this.parseNumberOrRef(token);

      case TokenType.STRING:
        return new PDFString(token.value);

      case TokenType.NAME:
        return new PDFName(token.value);

      case TokenType.BOOLEAN:
        return new PDFBoolean(token.value);

      case TokenType.NULL:
        return new PDFNull();

      case TokenType.ARRAY_START:
        return this.parseArray();

      case TokenType.DICT_START:
        return this.parseDictionary();

      default:
        throw new Error(`Unexpected token: ${token.type} at position ${token.position}`);
    }
  }

  /**
   * Parse number or indirect reference
   */
  parseNumberOrRef(numToken) {
    const savedPos = this.lexer.position;
    const next = this.lexer.nextToken();

    if (next.type === TokenType.NUMBER) {
      const third = this.lexer.nextToken();
      if (third.type === TokenType.REF) {
        // It's an indirect reference: n m R
        return new PDFReference(numToken.value, next.value);
      }
    }

    // Not a reference, restore position and return number
    this.lexer.seek(savedPos);
    return new PDFNumber(numToken.value);
  }

  /**
   * Parse array [...]
   */
  parseArray() {
    const items = [];

    while (true) {
      const next = this.lexer.peekToken();
      if (next.type === TokenType.ARRAY_END) {
        this.lexer.nextToken(); // consume ]
        break;
      }
      if (next.type === TokenType.EOF) {
        throw new Error('Unexpected end of file in array');
      }
      items.push(this.parseObject());
    }

    return new PDFArray(items);
  }

  /**
   * Parse dictionary << ... >>
   */
  parseDictionary() {
    const entries = {};

    while (true) {
      this.lexer.skipWhitespace();
      const next = this.lexer.peekToken();

      if (next.type === TokenType.DICT_END) {
        this.lexer.nextToken(); // consume >>
        break;
      }
      if (next.type === TokenType.EOF) {
        throw new Error('Unexpected end of file in dictionary');
      }

      // Key must be a name
      const keyToken = this.lexer.nextToken();
      if (keyToken.type !== TokenType.NAME) {
        throw new Error(`Expected name in dictionary, got ${keyToken.type}`);
      }

      // Parse value
      const value = this.parseObject();
      entries[keyToken.value] = value;
    }

    const dict = new PDFDictionary(entries);

    // Check if followed by stream
    this.lexer.skipWhitespace();
    const next = this.lexer.peekToken();
    if (next.type === TokenType.STREAM) {
      return this.parseStream(dict);
    }

    return dict;
  }

  /**
   * Parse stream data
   */
  parseStream(dictionary) {
    this.lexer.nextToken(); // consume 'stream'

    // Skip newline after 'stream'
    let ch = this.lexer.peek();
    if (ch === 0x0D) { // CR
      this.lexer.read();
      if (this.lexer.peek() === 0x0A) this.lexer.read(); // LF
    } else if (ch === 0x0A) { // LF
      this.lexer.read();
    }

    // Save current position before potentially seeking elsewhere
    const streamStartPos = this.lexer.position;

    // Get stream length
    let length = dictionary.get('Length');
    if (length instanceof PDFReference) {
      // Save position, resolve reference, restore position
      const savedPos = this.lexer.position;
      length = this.resolveReference(length);
      this.lexer.seek(savedPos);
    }
    const streamLength = length?.value || 0;

    // Read stream data from the saved start position
    const data = this.buffer.slice(streamStartPos, streamStartPos + streamLength);
    this.lexer.seek(streamStartPos + streamLength);

    // Skip to endstream
    this.lexer.skipWhitespace();
    const endToken = this.lexer.nextToken();
    if (endToken.type !== TokenType.ENDSTREAM) {
      // Try to find endstream if length was wrong
      const searchStr = 'endstream';
      let pos = startPos;
      while (pos < this.buffer.length - searchStr.length) {
        const slice = new TextDecoder('latin1').decode(
          this.buffer.slice(pos, pos + searchStr.length)
        );
        if (slice === searchStr) {
          break;
        }
        pos++;
      }
    }

    return new PDFStream(dictionary, new Uint8Array(data));
  }

  /**
   * Parse an indirect object: n m obj ... endobj
   */
  parseIndirectObject() {
    const objNum = this.lexer.nextToken().value;
    const gen = this.lexer.nextToken().value;
    const objToken = this.lexer.nextToken(); // 'obj'

    if (objToken.type !== TokenType.OBJ) {
      throw new Error(`Expected 'obj', got ${objToken.type}`);
    }

    const value = this.parseObject();

    // Consume endobj
    this.lexer.skipWhitespace();
    const endToken = this.lexer.nextToken();
    // endobj might not be present for streams

    return new PDFIndirectObject(objNum, gen, value);
  }

  /**
   * Get an object by reference
   */
  getObject(objectNumber, generation = 0) {
    const key = `${objectNumber}_${generation}`;

    // Return cached object if available
    if (this.objects[key]) {
      return this.objects[key];
    }

    const entry = this.xref[objectNumber];
    if (!entry) {
      return null;
    }

    if (entry.compressed) {
      // Object is in an object stream
      return this.getCompressedObject(entry.streamObjNum, entry.indexInStream);
    }

    // Seek to object offset and parse
    this.lexer.seek(entry.offset);
    const indirectObj = this.parseIndirectObject();

    this.objects[key] = indirectObj.value;
    return indirectObj.value;
  }

  /**
   * Get object from object stream (PDF 1.5+)
   */
  getCompressedObject(streamObjNum, index) {
    const stream = this.getObject(streamObjNum);
    if (!(stream instanceof PDFStream)) {
      throw new Error('Invalid object stream');
    }

    // Decode stream
    const data = stream.getDecodedData({
      decode: (name, data) => {
        if (name === 'FlateDecode') {
          const pako = require('pako');
          return pako.inflate(data);
        }
        return data;
      }
    });

    // Parse object stream header
    const n = stream.dictionary.get('N').value; // Number of objects
    const first = stream.dictionary.get('First').value; // Offset of first object

    // Parse index pairs
    const headerStr = new TextDecoder('latin1').decode(data.slice(0, first));
    const tokens = headerStr.trim().split(/\s+/).map(Number);

    // Find our object
    let objOffset = first;
    for (let i = 0; i < n; i++) {
      const objNum = tokens[i * 2];
      const offset = tokens[i * 2 + 1];

      if (i === index) {
        // Parse object at this offset
        const objData = data.slice(first + offset);
        const objLexer = new Lexer(objData);
        const parser = new PDFParser(objData);
        parser.lexer = objLexer;
        return parser.parseObject();
      }
    }

    return null;
  }

  /**
   * Resolve an indirect reference to its actual object
   */
  resolveReference(ref) {
    if (!(ref instanceof PDFReference)) {
      return ref;
    }
    return this.getObject(ref.objectNumber, ref.generation);
  }

  /**
   * Resolve all references in an object (deep)
   */
  resolveDeep(obj) {
    if (obj instanceof PDFReference) {
      return this.resolveDeep(this.resolveReference(obj));
    }

    if (obj instanceof PDFArray) {
      return new PDFArray(obj.items.map(item => this.resolveDeep(item)));
    }

    if (obj instanceof PDFDictionary) {
      const resolved = {};
      for (const [key, value] of Object.entries(obj.entries)) {
        resolved[key] = this.resolveDeep(value);
      }
      return new PDFDictionary(resolved);
    }

    return obj;
  }

  /**
   * Get the root catalog object
   */
  getCatalog() {
    const rootRef = this.trailer.get('Root');
    return this.resolveReference(rootRef);
  }

  /**
   * Get document info dictionary
   */
  getInfo() {
    const infoRef = this.trailer.get('Info');
    if (!infoRef) return null;
    return this.resolveReference(infoRef);
  }

  /**
   * Get all pages
   */
  getPages() {
    const catalog = this.getCatalog();
    const pagesRef = catalog.get('Pages');
    const pagesDict = this.resolveReference(pagesRef);

    return this.collectPages(pagesDict);
  }

  /**
   * Recursively collect all page objects
   */
  collectPages(pagesDict, inherited = {}) {
    const pages = [];

    // Inherit properties
    const props = { ...inherited };
    for (const key of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
      if (pagesDict.has(key)) {
        props[key] = pagesDict.get(key);
      }
    }

    const kids = pagesDict.get('Kids');
    if (!kids) return pages;

    for (const kidRef of kids.items) {
      const kid = this.resolveReference(kidRef);
      const type = kid.get('Type')?.name;

      if (type === 'Pages') {
        // Recurse into page tree node
        pages.push(...this.collectPages(kid, props));
      } else if (type === 'Page') {
        // Add inherited properties to page
        for (const [key, value] of Object.entries(props)) {
          if (!kid.has(key)) {
            kid.set(key, value);
          }
        }
        pages.push(kid);
      }
    }

    return pages;
  }

  /**
   * Get page count
   */
  getPageCount() {
    const catalog = this.getCatalog();
    const pagesRef = catalog.get('Pages');
    const pagesDict = this.resolveReference(pagesRef);
    return pagesDict.get('Count')?.value || 0;
  }
}

export default PDFParser;
