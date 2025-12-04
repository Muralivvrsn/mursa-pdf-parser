/**
 * Mursa PDF Parser - Basic Usage Examples
 *
 * This file demonstrates the main features of mursa-pdf-parser
 */

import { MursaPDF, parsePDF } from '../src/index.js';
import { writeFile } from 'fs/promises';
import { existsSync } from 'fs';

// Example PDF file path - replace with your own PDF
const PDF_PATH = process.argv[2] || './sample.pdf';

async function main() {
  console.log('='.repeat(60));
  console.log('Mursa PDF Parser - Example Usage');
  console.log('='.repeat(60));

  // Check if PDF file exists
  if (!existsSync(PDF_PATH)) {
    console.log(`\nNo PDF file found at: ${PDF_PATH}`);
    console.log('Usage: node examples/basic-usage.js <path-to-pdf>');
    console.log('\nShowing API examples instead:\n');
    showAPIExamples();
    return;
  }

  try {
    // Method 1: Using the convenience function
    console.log(`\nLoading PDF: ${PDF_PATH}`);
    const pdf = await parsePDF(PDF_PATH);

    // ============================================================
    // Basic Information
    // ============================================================
    console.log('\n--- Document Information ---');
    console.log(`PDF Version: ${pdf.getVersion()}`);
    console.log(`Page Count: ${pdf.getPageCount()}`);

    // ============================================================
    // Metadata
    // ============================================================
    console.log('\n--- Metadata ---');
    const metadata = pdf.getMetadata();

    if (metadata.info) {
      console.log('Document Info:');
      for (const [key, value] of Object.entries(metadata.info)) {
        console.log(`  ${key}: ${JSON.stringify(value)}`);
      }
    }

    if (metadata.structure) {
      console.log('\nDocument Structure:');
      console.log(`  Page Layout: ${metadata.structure.pageLayout}`);
      console.log(`  Page Mode: ${metadata.structure.pageMode}`);
      console.log(`  Has Outlines: ${metadata.structure.hasOutlines}`);
      console.log(`  Has Forms: ${metadata.structure.hasAcroForm}`);
    }

    // ============================================================
    // Text Extraction
    // ============================================================
    console.log('\n--- Text Extraction ---');
    const textResult = pdf.getTextWithPages();

    console.log(`Total pages with text: ${textResult.pages.length}`);

    // Show first page text (preview)
    if (textResult.pages.length > 0) {
      const firstPage = textResult.pages[0];
      const preview = firstPage.text.substring(0, 500);
      console.log(`\nPage 1 text preview (first 500 chars):`);
      console.log('-'.repeat(40));
      console.log(preview);
      console.log('-'.repeat(40));
    }

    // Full text extraction
    const fullText = pdf.getText();
    console.log(`\nTotal text length: ${fullText.length} characters`);

    // ============================================================
    // Image Extraction
    // ============================================================
    console.log('\n--- Image Extraction ---');
    const imageSummary = pdf.getImageSummary();

    console.log(`Total images: ${imageSummary.totalImages}`);
    console.log(`Total size: ${(imageSummary.totalSize / 1024).toFixed(2)} KB`);

    if (imageSummary.images.length > 0) {
      console.log('\nImages found:');
      for (const img of imageSummary.images.slice(0, 5)) {
        console.log(`  - ${img.name}: ${img.dimensions}, ${img.format}, ${img.colorSpace}`);
      }
      if (imageSummary.images.length > 5) {
        console.log(`  ... and ${imageSummary.images.length - 5} more`);
      }
    }

    // ============================================================
    // Outlines (Bookmarks)
    // ============================================================
    console.log('\n--- Outlines (Bookmarks) ---');
    const outlines = pdf.getOutlines();

    if (outlines && outlines.length > 0) {
      console.log(`Found ${outlines.length} top-level bookmarks:`);
      for (const outline of outlines.slice(0, 5)) {
        console.log(`  - ${outline.title}`);
        if (outline.children.length > 0) {
          console.log(`    (${outline.children.length} children)`);
        }
      }
    } else {
      console.log('No bookmarks found');
    }

    // ============================================================
    // Save extracted text to file
    // ============================================================
    const outputPath = PDF_PATH.replace('.pdf', '_extracted.txt');
    await writeFile(outputPath, fullText, 'utf-8');
    console.log(`\n✓ Extracted text saved to: ${outputPath}`);

    console.log('\n' + '='.repeat(60));
    console.log('Done!');

  } catch (error) {
    console.error('\nError parsing PDF:', error.message);
    console.error(error.stack);
  }
}

function showAPIExamples() {
  console.log(`
// ============================================================
// Mursa PDF Parser - API Examples
// ============================================================

// 1. Load a PDF from file
import { MursaPDF, parsePDF } from 'mursa-pdf-parser';

const pdf = await MursaPDF.load('document.pdf');
// or
const pdf = await parsePDF('document.pdf');

// 2. Load from Buffer
const buffer = fs.readFileSync('document.pdf');
const pdf = MursaPDF.fromBuffer(buffer);

// 3. Load from base64
const pdf = MursaPDF.fromBase64(base64String);

// ============================================================
// Text Extraction
// ============================================================

// Get all text
const text = pdf.getText();

// Get text with page info
const result = pdf.getTextWithPages();
// result = {
//   text: "full document text...",
//   pages: [
//     { pageNumber: 1, text: "page 1 text...", items: [...] },
//     { pageNumber: 2, text: "page 2 text...", items: [...] },
//   ]
// }

// Get text from specific page
const page1Text = pdf.getTextFromPage(1);

// ============================================================
// Metadata
// ============================================================

// Get all metadata
const metadata = pdf.getMetadata();
// metadata = {
//   info: { Title, Author, Subject, Keywords, Creator, ... },
//   xmp: { raw, parsed },
//   structure: { version, pageCount, pageLayout, ... }
// }

// Get document info only
const info = pdf.getInfo();
// info = { Title: "...", Author: "...", ... }

// Get XMP metadata
const xmp = pdf.getXMP();

// Get outlines (bookmarks)
const outlines = pdf.getOutlines();

// ============================================================
// Images
// ============================================================

// Get all images
const images = pdf.getImages();

// Get images as files (with proper extensions)
const files = pdf.getImageFiles();
// files = [
//   { filename: "image_1.jpg", mimeType: "image/jpeg", data: Uint8Array, ... },
//   ...
// ]

// Get image summary
const summary = pdf.getImageSummary();

// ============================================================
// Document Info
// ============================================================

const version = pdf.getVersion();     // "1.7"
const pageCount = pdf.getPageCount(); // 10
const pages = pdf.getPages();         // Array of page objects
const catalog = pdf.getCatalog();     // Document catalog

// ============================================================
// Low-level Access
// ============================================================

// Get raw PDF object by number
const obj = pdf.getObject(5, 0);

// Resolve a reference
const resolved = pdf.resolveReference(ref);

// Get cross-reference table
const xref = pdf.getXRef();

// Get trailer
const trailer = pdf.getTrailer();
`);
}

main();
