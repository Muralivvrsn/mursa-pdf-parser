/**
 * Mursa PDF Parser - PDF Object Types
 *
 * PDF has several object types that make up the document structure.
 * This module defines classes for each PDF object type.
 */

/**
 * Base class for all PDF objects
 */
export class PDFObject {
  constructor(type) {
    this.type = type;
  }
}

/**
 * PDF Name object - /Name
 */
export class PDFName extends PDFObject {
  constructor(name) {
    super('name');
    this.name = name;
  }

  toString() {
    return `/${this.name}`;
  }

  equals(other) {
    return other instanceof PDFName && other.name === this.name;
  }
}

/**
 * PDF String object - (string) or <hex>
 */
export class PDFString extends PDFObject {
  constructor(value, isHex = false) {
    super('string');
    this.value = value;
    this.isHex = isHex;
  }

  toString() {
    return this.value;
  }

  /**
   * Decode as UTF-16BE if it starts with BOM
   */
  toUnicode() {
    if (this.value.length >= 2) {
      const bom = (this.value.charCodeAt(0) << 8) | this.value.charCodeAt(1);
      if (bom === 0xFEFF) {
        // UTF-16BE
        let result = '';
        for (let i = 2; i < this.value.length; i += 2) {
          const code = (this.value.charCodeAt(i) << 8) | this.value.charCodeAt(i + 1);
          result += String.fromCharCode(code);
        }
        return result;
      }
    }
    return this.value;
  }
}

/**
 * PDF Number object (integer or real)
 */
export class PDFNumber extends PDFObject {
  constructor(value) {
    super('number');
    this.value = value;
  }

  toString() {
    return String(this.value);
  }
}

/**
 * PDF Boolean object
 */
export class PDFBoolean extends PDFObject {
  constructor(value) {
    super('boolean');
    this.value = value;
  }

  toString() {
    return String(this.value);
  }
}

/**
 * PDF Null object
 */
export class PDFNull extends PDFObject {
  constructor() {
    super('null');
    this.value = null;
  }

  toString() {
    return 'null';
  }
}

/**
 * PDF Array object - [...]
 */
export class PDFArray extends PDFObject {
  constructor(items = []) {
    super('array');
    this.items = items;
  }

  get length() {
    return this.items.length;
  }

  get(index) {
    return this.items[index];
  }

  push(item) {
    this.items.push(item);
  }

  forEach(callback) {
    this.items.forEach(callback);
  }

  map(callback) {
    return this.items.map(callback);
  }

  toString() {
    return `[${this.items.map(i => String(i)).join(' ')}]`;
  }
}

/**
 * PDF Dictionary object - << /Key Value ... >>
 */
export class PDFDictionary extends PDFObject {
  constructor(entries = {}) {
    super('dictionary');
    this.entries = entries;
  }

  get(key) {
    const k = key.startsWith('/') ? key.slice(1) : key;
    return this.entries[k];
  }

  set(key, value) {
    const k = key.startsWith('/') ? key.slice(1) : key;
    this.entries[k] = value;
  }

  has(key) {
    const k = key.startsWith('/') ? key.slice(1) : key;
    return k in this.entries;
  }

  keys() {
    return Object.keys(this.entries);
  }

  values() {
    return Object.values(this.entries);
  }

  forEach(callback) {
    for (const [key, value] of Object.entries(this.entries)) {
      callback(value, key);
    }
  }

  toString() {
    const pairs = Object.entries(this.entries)
      .map(([k, v]) => `/${k} ${v}`)
      .join(' ');
    return `<< ${pairs} >>`;
  }
}

/**
 * PDF Stream object - dictionary followed by stream data
 */
export class PDFStream extends PDFObject {
  constructor(dictionary, data) {
    super('stream');
    this.dictionary = dictionary;
    this.data = data; // Raw bytes (Uint8Array)
    this._decodedData = null;
  }

  get length() {
    return this.dictionary.get('Length')?.value || this.data?.length || 0;
  }

  get filter() {
    const f = this.dictionary.get('Filter');
    if (!f) return [];
    if (f instanceof PDFName) return [f.name];
    if (f instanceof PDFArray) return f.items.map(n => n.name);
    return [];
  }

  get decodeParms() {
    return this.dictionary.get('DecodeParms');
  }

  /**
   * Get decoded stream data
   */
  getDecodedData(filterHandler) {
    if (this._decodedData) return this._decodedData;
    if (!this.data) return null;

    let data = this.data;
    const filters = this.filter;

    for (const filterName of filters) {
      if (filterHandler) {
        data = filterHandler.decode(filterName, data, this.decodeParms);
      }
    }

    this._decodedData = data;
    return data;
  }

  toString() {
    return `stream(${this.length} bytes, filters: ${this.filter.join(', ')})`;
  }
}

/**
 * PDF Indirect Reference - n m R
 */
export class PDFReference extends PDFObject {
  constructor(objectNumber, generation = 0) {
    super('reference');
    this.objectNumber = objectNumber;
    this.generation = generation;
  }

  toString() {
    return `${this.objectNumber} ${this.generation} R`;
  }

  equals(other) {
    return other instanceof PDFReference &&
           other.objectNumber === this.objectNumber &&
           other.generation === this.generation;
  }
}

/**
 * PDF Indirect Object - n m obj ... endobj
 */
export class PDFIndirectObject extends PDFObject {
  constructor(objectNumber, generation, value) {
    super('indirect');
    this.objectNumber = objectNumber;
    this.generation = generation;
    this.value = value;
  }

  toString() {
    return `${this.objectNumber} ${this.generation} obj ${this.value} endobj`;
  }
}

export default {
  PDFObject,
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
};
