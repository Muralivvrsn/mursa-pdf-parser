/**
 * Mursa PDF Parser
 *
 * A comprehensive PDF parsing library for Node.js
 *
 * Features:
 * - Text extraction with positioning
 * - Metadata extraction (Document Info + XMP)
 * - Image extraction
 * - Full PDF object model access
 *
 * @example
 * import { MursaPDF } from 'mursa-pdf-parser';
 *
 * // Parse a PDF file
 * const pdf = await MursaPDF.load('document.pdf');
 *
 * // Extract text
 * const text = pdf.getText();
 *
 * // Get metadata
 * const metadata = pdf.getMetadata();
 *
 * // Extract images
 * const images = pdf.getImages();
 */

import { readFile } from 'fs/promises';
import { PDFParser } from './core/parser.js';
import { TextExtractor } from './extraction/text.js';
import { MetadataExtractor } from './extraction/metadata.js';
import { ImageExtractor } from './extraction/images.js';
import { FilterHandler } from './filters/index.js';

// Re-export core modules
export { PDFParser } from './core/parser.js';
export { Lexer, TokenType, Token } from './core/lexer.js';
export {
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
} from './core/objects.js';
export { FilterHandler } from './filters/index.js';
export { TextExtractor } from './extraction/text.js';
export { MetadataExtractor } from './extraction/metadata.js';
export { ImageExtractor } from './extraction/images.js';

/**
 * MursaPDF - Main API class for PDF parsing
 */
export class MursaPDF {
  /**
   * Create a MursaPDF instance
   * @param {Uint8Array|Buffer} buffer - PDF file data
   */
  constructor(buffer) {
    this.buffer = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    this.parser = new PDFParser(this.buffer);
    this.parser.parse();

    // Lazy-loaded extractors
    this._textExtractor = null;
    this._metadataExtractor = null;
    this._imageExtractor = null;
  }

  /**
   * Load a PDF from a file path
   * @param {string} filePath - Path to the PDF file
   * @returns {Promise<MursaPDF>}
   */
  static async load(filePath) {
    const buffer = await readFile(filePath);
    return new MursaPDF(buffer);
  }

  /**
   * Load a PDF from a Buffer or Uint8Array
   * @param {Uint8Array|Buffer} buffer - PDF data
   * @returns {MursaPDF}
   */
  static fromBuffer(buffer) {
    return new MursaPDF(buffer);
  }

  /**
   * Load a PDF from a base64 string
   * @param {string} base64 - Base64 encoded PDF data
   * @returns {MursaPDF}
   */
  static fromBase64(base64) {
    const buffer = Buffer.from(base64, 'base64');
    return new MursaPDF(buffer);
  }

  // ============================================================
  // Text Extraction
  // ============================================================

  /**
   * Get the text extractor
   * @returns {TextExtractor}
   */
  get textExtractor() {
    if (!this._textExtractor) {
      this._textExtractor = new TextExtractor(this.parser);
    }
    return this._textExtractor;
  }

  /**
   * Extract all text from the PDF
   * @returns {string} All text content
   */
  getText() {
    return this.textExtractor.extractAll().text;
  }

  /**
   * Extract text with page information
   * @returns {{ text: string, pages: Array<{ pageNumber: number, text: string, items: Array }> }}
   */
  getTextWithPages() {
    return this.textExtractor.extractAll();
  }

  /**
   * Extract text from a specific page
   * @param {number} pageNumber - Page number (1-indexed)
   * @returns {string} Text content from the page
   */
  getTextFromPage(pageNumber) {
    const pages = this.parser.getPages();
    if (pageNumber < 1 || pageNumber > pages.length) {
      throw new Error(`Page ${pageNumber} does not exist (document has ${pages.length} pages)`);
    }
    return this.textExtractor.extractFromPage(pages[pageNumber - 1], pageNumber).text;
  }

  // ============================================================
  // Metadata Extraction
  // ============================================================

  /**
   * Get the metadata extractor
   * @returns {MetadataExtractor}
   */
  get metadataExtractor() {
    if (!this._metadataExtractor) {
      this._metadataExtractor = new MetadataExtractor(this.parser);
    }
    return this._metadataExtractor;
  }

  /**
   * Get all metadata
   * @returns {{ info: Object, xmp: Object, structure: Object }}
   */
  getMetadata() {
    return this.metadataExtractor.extract();
  }

  /**
   * Get document info (Title, Author, etc.)
   * @returns {Object}
   */
  getInfo() {
    return this.metadataExtractor.extractDocumentInfo();
  }

  /**
   * Get XMP metadata
   * @returns {Object|null}
   */
  getXMP() {
    return this.metadataExtractor.extractXMP();
  }

  /**
   * Get document outlines (bookmarks)
   * @returns {Array}
   */
  getOutlines() {
    return this.metadataExtractor.extractOutlines();
  }

  // ============================================================
  // Image Extraction
  // ============================================================

  /**
   * Get the image extractor
   * @returns {ImageExtractor}
   */
  get imageExtractor() {
    if (!this._imageExtractor) {
      this._imageExtractor = new ImageExtractor(this.parser);
    }
    return this._imageExtractor;
  }

  /**
   * Get all images from the PDF
   * @returns {Array} Image information and data
   */
  getImages() {
    return this.imageExtractor.extractAll();
  }

  /**
   * Get images as files (with proper extensions)
   * @returns {Array<{ filename: string, mimeType: string, data: Uint8Array, width: number, height: number }>}
   */
  getImageFiles() {
    return this.imageExtractor.getImageFiles();
  }

  /**
   * Get image summary
   * @returns {Object} Summary of images in the PDF
   */
  getImageSummary() {
    return this.imageExtractor.getSummary();
  }

  // ============================================================
  // Document Information
  // ============================================================

  /**
   * Get PDF version
   * @returns {string}
   */
  getVersion() {
    return this.parser.version;
  }

  /**
   * Get page count
   * @returns {number}
   */
  getPageCount() {
    return this.parser.getPageCount();
  }

  /**
   * Get all pages
   * @returns {Array}
   */
  getPages() {
    return this.parser.getPages();
  }

  /**
   * Get document catalog
   * @returns {Object}
   */
  getCatalog() {
    return this.parser.getCatalog();
  }

  // ============================================================
  // Low-level Access
  // ============================================================

  /**
   * Get raw PDF object by object number
   * @param {number} objectNumber
   * @param {number} [generation=0]
   * @returns {Object}
   */
  getObject(objectNumber, generation = 0) {
    return this.parser.getObject(objectNumber, generation);
  }

  /**
   * Resolve a reference to its actual object
   * @param {Object} ref - PDF reference object
   * @returns {Object}
   */
  resolveReference(ref) {
    return this.parser.resolveReference(ref);
  }

  /**
   * Get cross-reference table
   * @returns {Object}
   */
  getXRef() {
    return this.parser.xref;
  }

  /**
   * Get trailer dictionary
   * @returns {Object}
   */
  getTrailer() {
    return this.parser.trailer;
  }
}

// Default export
export default MursaPDF;

/**
 * Parse a PDF file (convenience function)
 * @param {string|Uint8Array|Buffer} input - File path or PDF data
 * @returns {Promise<MursaPDF>}
 */
export async function parsePDF(input) {
  if (typeof input === 'string') {
    return MursaPDF.load(input);
  }
  return MursaPDF.fromBuffer(input);
}
