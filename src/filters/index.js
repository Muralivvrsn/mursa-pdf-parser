/**
 * Mursa PDF Parser - Filter/Decompression Module
 *
 * PDF streams can be compressed using various filters.
 * This module handles decoding of the most common filters:
 * - FlateDecode (zlib/deflate) - most common
 * - ASCIIHexDecode
 * - ASCII85Decode
 * - LZWDecode
 * - RunLengthDecode
 */

import pako from 'pako';

/**
 * FilterHandler - manages stream decoding
 */
export class FilterHandler {
  constructor() {
    this.filters = {
      FlateDecode: this.decodeFlateDecode.bind(this),
      Fl: this.decodeFlateDecode.bind(this), // Abbreviation
      ASCIIHexDecode: this.decodeASCIIHex.bind(this),
      AHx: this.decodeASCIIHex.bind(this),
      ASCII85Decode: this.decodeASCII85.bind(this),
      A85: this.decodeASCII85.bind(this),
      LZWDecode: this.decodeLZW.bind(this),
      LZW: this.decodeLZW.bind(this),
      RunLengthDecode: this.decodeRunLength.bind(this),
      RL: this.decodeRunLength.bind(this),
    };
  }

  /**
   * Decode data using specified filter
   */
  decode(filterName, data, decodeParms = null) {
    const decoder = this.filters[filterName];
    if (!decoder) {
      console.warn(`Unknown filter: ${filterName}, returning raw data`);
      return data;
    }

    try {
      let decoded = decoder(data, decodeParms);

      // Apply predictor if specified
      if (decodeParms) {
        const predictor = decodeParms.get?.('Predictor')?.value || 1;
        if (predictor > 1) {
          decoded = this.applyPredictor(decoded, decodeParms);
        }
      }

      return decoded;
    } catch (err) {
      console.error(`Error decoding ${filterName}:`, err.message);
      return data;
    }
  }

  /**
   * Decode multiple filters in sequence
   */
  decodeChain(filters, data, decodeParmsArray = null) {
    let result = data;

    for (let i = 0; i < filters.length; i++) {
      const filter = filters[i];
      const parms = decodeParmsArray?.[i] || null;
      result = this.decode(filter, result, parms);
    }

    return result;
  }

  /**
   * FlateDecode - zlib/deflate compression
   * This is the most common filter in PDFs
   */
  decodeFlateDecode(data, decodeParms) {
    // Ensure we have a Uint8Array
    const input = data instanceof Uint8Array ? data : new Uint8Array(data);

    try {
      // pako.inflate handles both raw deflate and zlib wrapped data
      return pako.inflate(input);
    } catch (err) {
      // Try raw inflate if zlib fails
      try {
        return pako.inflateRaw(input);
      } catch (err2) {
        throw new Error(`FlateDecode failed: ${err.message}`);
      }
    }
  }

  /**
   * ASCIIHexDecode - hex string encoding
   */
  decodeASCIIHex(data, decodeParms) {
    const str = typeof data === 'string'
      ? data
      : new TextDecoder('latin1').decode(data);

    // Remove whitespace and find end marker
    const cleaned = str.replace(/\s/g, '').replace(/>.*$/, '');

    // Pad if odd length
    const hex = cleaned.length % 2 ? cleaned + '0' : cleaned;

    // Convert to bytes
    const result = new Uint8Array(hex.length / 2);
    for (let i = 0; i < hex.length; i += 2) {
      result[i / 2] = parseInt(hex.substr(i, 2), 16);
    }

    return result;
  }

  /**
   * ASCII85Decode (btoa) - base-85 encoding
   */
  decodeASCII85(data, decodeParms) {
    const str = typeof data === 'string'
      ? data
      : new TextDecoder('latin1').decode(data);

    // Find start and end markers
    let input = str;
    if (input.startsWith('<~')) input = input.slice(2);
    const endIdx = input.indexOf('~>');
    if (endIdx !== -1) input = input.slice(0, endIdx);

    // Remove whitespace
    input = input.replace(/\s/g, '');

    const output = [];
    let i = 0;

    while (i < input.length) {
      // Handle 'z' shortcut for all zeros
      if (input[i] === 'z') {
        output.push(0, 0, 0, 0);
        i++;
        continue;
      }

      // Read up to 5 characters
      let tuple = 0;
      let count = 0;

      for (let j = 0; j < 5 && i < input.length; j++, i++) {
        const ch = input.charCodeAt(i) - 33; // ASCII 33 is '!'
        tuple = tuple * 85 + ch;
        count++;
      }

      // Pad if less than 5 characters
      for (let j = count; j < 5; j++) {
        tuple = tuple * 85 + 84; // 'u' - 33 = 84
      }

      // Extract bytes
      const bytes = [
        (tuple >> 24) & 0xFF,
        (tuple >> 16) & 0xFF,
        (tuple >> 8) & 0xFF,
        tuple & 0xFF,
      ];

      // Only output count-1 bytes for partial groups
      const numBytes = count === 5 ? 4 : count - 1;
      for (let j = 0; j < numBytes; j++) {
        output.push(bytes[j]);
      }
    }

    return new Uint8Array(output);
  }

  /**
   * LZWDecode - LZW compression
   */
  decodeLZW(data, decodeParms) {
    const earlyChange = decodeParms?.get?.('EarlyChange')?.value ?? 1;

    const input = data instanceof Uint8Array ? data : new Uint8Array(data);
    const output = [];

    // Initialize dictionary with single-byte values
    let dictionary = [];
    for (let i = 0; i < 256; i++) {
      dictionary[i] = [i];
    }

    let nextCode = 258; // 256 = clear, 257 = end
    let codeSize = 9;
    let prevEntry = null;

    // Bit reader
    let bitBuffer = 0;
    let bitsInBuffer = 0;
    let bytePos = 0;

    const readCode = () => {
      while (bitsInBuffer < codeSize && bytePos < input.length) {
        bitBuffer = (bitBuffer << 8) | input[bytePos++];
        bitsInBuffer += 8;
      }

      if (bitsInBuffer < codeSize) return -1;

      bitsInBuffer -= codeSize;
      const code = (bitBuffer >> bitsInBuffer) & ((1 << codeSize) - 1);
      return code;
    };

    while (true) {
      const code = readCode();
      if (code === -1 || code === 257) break; // End

      if (code === 256) {
        // Clear - reset dictionary
        dictionary = [];
        for (let i = 0; i < 256; i++) {
          dictionary[i] = [i];
        }
        nextCode = 258;
        codeSize = 9;
        prevEntry = null;
        continue;
      }

      let entry;
      if (code < nextCode) {
        entry = dictionary[code];
      } else if (code === nextCode && prevEntry) {
        entry = [...prevEntry, prevEntry[0]];
      } else {
        throw new Error('Invalid LZW code');
      }

      // Output entry
      for (const byte of entry) {
        output.push(byte);
      }

      // Add new entry to dictionary
      if (prevEntry) {
        dictionary[nextCode++] = [...prevEntry, entry[0]];

        // Increase code size if needed
        const threshold = earlyChange ? nextCode : nextCode + 1;
        if (threshold >= (1 << codeSize) && codeSize < 12) {
          codeSize++;
        }
      }

      prevEntry = entry;
    }

    return new Uint8Array(output);
  }

  /**
   * RunLengthDecode - simple run-length encoding
   */
  decodeRunLength(data, decodeParms) {
    const input = data instanceof Uint8Array ? data : new Uint8Array(data);
    const output = [];
    let i = 0;

    while (i < input.length) {
      const length = input[i++];

      if (length === 128) {
        // End of data
        break;
      } else if (length < 128) {
        // Copy next length+1 bytes literally
        const count = length + 1;
        for (let j = 0; j < count && i < input.length; j++) {
          output.push(input[i++]);
        }
      } else {
        // Repeat next byte 257-length times
        const count = 257 - length;
        const byte = input[i++];
        for (let j = 0; j < count; j++) {
          output.push(byte);
        }
      }
    }

    return new Uint8Array(output);
  }

  /**
   * Apply PNG/TIFF predictor for image data
   */
  applyPredictor(data, decodeParms) {
    const predictor = decodeParms.get?.('Predictor')?.value || 1;

    if (predictor === 1) return data; // No prediction

    const columns = decodeParms.get?.('Columns')?.value || 1;
    const colors = decodeParms.get?.('Colors')?.value || 1;
    const bitsPerComponent = decodeParms.get?.('BitsPerComponent')?.value || 8;

    const bytesPerPixel = Math.ceil((colors * bitsPerComponent) / 8);
    const rowBytes = Math.ceil((columns * colors * bitsPerComponent) / 8);

    if (predictor === 2) {
      // TIFF predictor
      return this.applyTIFFPredictor(data, rowBytes, bytesPerPixel);
    }

    if (predictor >= 10 && predictor <= 15) {
      // PNG predictors
      return this.applyPNGPredictor(data, rowBytes, bytesPerPixel);
    }

    return data;
  }

  /**
   * TIFF predictor 2
   */
  applyTIFFPredictor(data, rowBytes, bytesPerPixel) {
    const output = new Uint8Array(data.length);
    const numRows = Math.floor(data.length / rowBytes);

    for (let row = 0; row < numRows; row++) {
      const rowStart = row * rowBytes;

      for (let i = 0; i < rowBytes; i++) {
        const left = i >= bytesPerPixel ? output[rowStart + i - bytesPerPixel] : 0;
        output[rowStart + i] = (data[rowStart + i] + left) & 0xFF;
      }
    }

    return output;
  }

  /**
   * PNG predictors (10-15)
   */
  applyPNGPredictor(data, rowBytes, bytesPerPixel) {
    // Each row has a filter byte prefix
    const actualRowBytes = rowBytes + 1;
    const numRows = Math.floor(data.length / actualRowBytes);
    const output = new Uint8Array(numRows * rowBytes);

    let prevRow = new Uint8Array(rowBytes);

    for (let row = 0; row < numRows; row++) {
      const srcOffset = row * actualRowBytes;
      const dstOffset = row * rowBytes;
      const filterType = data[srcOffset];

      const currentRow = new Uint8Array(rowBytes);

      for (let i = 0; i < rowBytes; i++) {
        const raw = data[srcOffset + 1 + i];
        const left = i >= bytesPerPixel ? currentRow[i - bytesPerPixel] : 0;
        const up = prevRow[i];
        const upLeft = i >= bytesPerPixel ? prevRow[i - bytesPerPixel] : 0;

        let value;
        switch (filterType) {
          case 0: // None
            value = raw;
            break;
          case 1: // Sub
            value = (raw + left) & 0xFF;
            break;
          case 2: // Up
            value = (raw + up) & 0xFF;
            break;
          case 3: // Average
            value = (raw + Math.floor((left + up) / 2)) & 0xFF;
            break;
          case 4: // Paeth
            value = (raw + this.paethPredictor(left, up, upLeft)) & 0xFF;
            break;
          default:
            value = raw;
        }

        currentRow[i] = value;
        output[dstOffset + i] = value;
      }

      prevRow = currentRow;
    }

    return output;
  }

  /**
   * Paeth predictor function for PNG
   */
  paethPredictor(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);

    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  }
}

export default FilterHandler;
