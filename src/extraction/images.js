/**
 * Mursa PDF Parser - Image Extraction Module
 *
 * Extracts images from PDF documents including:
 * - Inline images
 * - XObject images
 * - Image masks
 * - Various color spaces and compressions
 */

import { PDFStream, PDFReference, PDFArray, PDFName } from '../core/objects.js';
import { FilterHandler } from '../filters/index.js';

/**
 * ImageExtractor - extracts images from PDF documents
 */
export class ImageExtractor {
  constructor(parser) {
    this.parser = parser;
    this.filterHandler = new FilterHandler();
  }

  /**
   * Extract all images from the PDF
   */
  extractAll() {
    const pages = this.parser.getPages();
    const images = [];

    for (let i = 0; i < pages.length; i++) {
      const pageImages = this.extractFromPage(pages[i], i + 1);
      images.push(...pageImages);
    }

    return images;
  }

  /**
   * Extract images from a single page
   */
  extractFromPage(page, pageNumber) {
    const images = [];

    // Get XObject resources
    const resources = this.parser.resolveReference(page.get('Resources'));
    const xObjects = resources?.get?.('XObject');

    if (xObjects) {
      for (const name of xObjects.keys()) {
        const xObject = this.parser.resolveReference(xObjects.get(name));

        if (xObject instanceof PDFStream) {
          const subtype = xObject.dictionary.get('Subtype')?.name;

          if (subtype === 'Image') {
            const image = this.extractImage(xObject, name, pageNumber);
            if (image) images.push(image);
          }
        }
      }
    }

    return images;
  }

  /**
   * Extract a single image XObject
   */
  extractImage(imageStream, name, pageNumber) {
    const dict = imageStream.dictionary;

    // Basic image properties
    const width = dict.get('Width')?.value;
    const height = dict.get('Height')?.value;
    const bitsPerComponent = dict.get('BitsPerComponent')?.value || 8;
    const colorSpace = this.getColorSpace(dict.get('ColorSpace'));
    const filter = imageStream.filter;

    // Image info
    const imageInfo = {
      name,
      pageNumber,
      width,
      height,
      bitsPerComponent,
      colorSpace: colorSpace.name,
      filter: filter.join(', ') || 'none',
      size: imageStream.data?.length || 0,
    };

    // Get decode parameters
    const decodeParms = dict.get('DecodeParms');
    const decodedParms = this.parser.resolveReference(decodeParms);

    // Get raw image data
    let rawData = imageStream.data;

    // Check for DCTDecode (JPEG) or JPXDecode (JPEG2000) - can be extracted directly
    if (filter.includes('DCTDecode')) {
      imageInfo.format = 'jpeg';
      imageInfo.data = rawData; // JPEG data can be used directly
      return imageInfo;
    }

    if (filter.includes('JPXDecode')) {
      imageInfo.format = 'jpeg2000';
      imageInfo.data = rawData;
      return imageInfo;
    }

    // For other formats, decode the stream
    try {
      for (const f of filter) {
        rawData = this.filterHandler.decode(f, rawData, decodedParms);
      }

      imageInfo.format = 'raw';
      imageInfo.data = rawData;
      imageInfo.componentsPerPixel = colorSpace.components;

      // Handle image mask
      if (dict.get('ImageMask')?.value === true) {
        imageInfo.isMask = true;
      }

      // Handle soft mask (alpha channel)
      const sMask = dict.get('SMask');
      if (sMask) {
        const sMaskStream = this.parser.resolveReference(sMask);
        if (sMaskStream instanceof PDFStream) {
          imageInfo.hasSoftMask = true;
          imageInfo.softMask = this.extractImage(sMaskStream, `${name}_mask`, pageNumber);
        }
      }

      return imageInfo;
    } catch (err) {
      console.error(`Error extracting image ${name}:`, err.message);
      imageInfo.error = err.message;
      return imageInfo;
    }
  }

  /**
   * Parse color space
   */
  getColorSpace(colorSpaceObj) {
    if (!colorSpaceObj) {
      return { name: 'DeviceGray', components: 1 };
    }

    // Direct name
    if (colorSpaceObj instanceof PDFName) {
      return this.resolveColorSpaceName(colorSpaceObj.name);
    }

    // Reference
    if (colorSpaceObj instanceof PDFReference) {
      const resolved = this.parser.resolveReference(colorSpaceObj);
      return this.getColorSpace(resolved);
    }

    // Array (e.g., [/Indexed /DeviceRGB 255 <...>])
    if (colorSpaceObj instanceof PDFArray) {
      const name = colorSpaceObj.get(0)?.name;

      switch (name) {
        case 'Indexed':
        case 'I':
          return {
            name: 'Indexed',
            components: 1,
            base: this.getColorSpace(colorSpaceObj.get(1)),
            hival: colorSpaceObj.get(2)?.value || 255,
          };

        case 'ICCBased':
          const iccStream = this.parser.resolveReference(colorSpaceObj.get(1));
          const n = iccStream?.dictionary?.get('N')?.value || 3;
          return {
            name: 'ICCBased',
            components: n,
          };

        case 'Separation':
          return {
            name: 'Separation',
            components: 1,
            colorant: colorSpaceObj.get(1)?.name,
          };

        case 'DeviceN':
          const colorants = colorSpaceObj.get(1);
          return {
            name: 'DeviceN',
            components: colorants?.length || 1,
          };

        case 'CalGray':
          return { name: 'CalGray', components: 1 };

        case 'CalRGB':
          return { name: 'CalRGB', components: 3 };

        case 'Lab':
          return { name: 'Lab', components: 3 };

        default:
          return this.resolveColorSpaceName(name);
      }
    }

    return { name: 'DeviceGray', components: 1 };
  }

  /**
   * Resolve a color space name to components
   */
  resolveColorSpaceName(name) {
    switch (name) {
      case 'DeviceGray':
      case 'G':
        return { name: 'DeviceGray', components: 1 };

      case 'DeviceRGB':
      case 'RGB':
        return { name: 'DeviceRGB', components: 3 };

      case 'DeviceCMYK':
      case 'CMYK':
        return { name: 'DeviceCMYK', components: 4 };

      default:
        return { name: name || 'DeviceGray', components: 1 };
    }
  }

  /**
   * Convert raw image data to a format suitable for display
   * Returns image data in RGBA format
   */
  toRGBA(imageInfo) {
    if (!imageInfo.data || imageInfo.format === 'jpeg' || imageInfo.format === 'jpeg2000') {
      return null; // JPEG/JP2K should be decoded by browser
    }

    const { width, height, data, colorSpace, bitsPerComponent = 8 } = imageInfo;
    const rgba = new Uint8ClampedArray(width * height * 4);

    const components = imageInfo.componentsPerPixel || 1;
    const maxVal = (1 << bitsPerComponent) - 1;

    for (let i = 0; i < width * height; i++) {
      const srcIdx = i * components;
      const dstIdx = i * 4;

      if (colorSpace === 'DeviceGray') {
        const gray = Math.round((data[srcIdx] / maxVal) * 255);
        rgba[dstIdx] = gray;
        rgba[dstIdx + 1] = gray;
        rgba[dstIdx + 2] = gray;
        rgba[dstIdx + 3] = 255;
      } else if (colorSpace === 'DeviceRGB' || colorSpace === 'CalRGB') {
        rgba[dstIdx] = Math.round((data[srcIdx] / maxVal) * 255);
        rgba[dstIdx + 1] = Math.round((data[srcIdx + 1] / maxVal) * 255);
        rgba[dstIdx + 2] = Math.round((data[srcIdx + 2] / maxVal) * 255);
        rgba[dstIdx + 3] = 255;
      } else if (colorSpace === 'DeviceCMYK') {
        // Convert CMYK to RGB
        const c = data[srcIdx] / maxVal;
        const m = data[srcIdx + 1] / maxVal;
        const y = data[srcIdx + 2] / maxVal;
        const k = data[srcIdx + 3] / maxVal;

        rgba[dstIdx] = Math.round(255 * (1 - c) * (1 - k));
        rgba[dstIdx + 1] = Math.round(255 * (1 - m) * (1 - k));
        rgba[dstIdx + 2] = Math.round(255 * (1 - y) * (1 - k));
        rgba[dstIdx + 3] = 255;
      } else {
        // Default: treat as grayscale
        const gray = data[srcIdx] || 0;
        rgba[dstIdx] = gray;
        rgba[dstIdx + 1] = gray;
        rgba[dstIdx + 2] = gray;
        rgba[dstIdx + 3] = 255;
      }
    }

    return rgba;
  }

  /**
   * Extract images and save as individual files (returns file info)
   */
  getImageFiles() {
    const images = this.extractAll();
    const files = [];

    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      const baseName = `image_${i + 1}_page${img.pageNumber}`;

      if (img.format === 'jpeg') {
        files.push({
          filename: `${baseName}.jpg`,
          mimeType: 'image/jpeg',
          data: img.data,
          width: img.width,
          height: img.height,
        });
      } else if (img.format === 'jpeg2000') {
        files.push({
          filename: `${baseName}.jp2`,
          mimeType: 'image/jp2',
          data: img.data,
          width: img.width,
          height: img.height,
        });
      } else if (img.format === 'raw' && img.data) {
        // Raw data - would need additional processing for common formats
        files.push({
          filename: `${baseName}.raw`,
          mimeType: 'application/octet-stream',
          data: img.data,
          width: img.width,
          height: img.height,
          colorSpace: img.colorSpace,
          bitsPerComponent: img.bitsPerComponent,
        });
      }
    }

    return files;
  }

  /**
   * Get summary of all images in the PDF
   */
  getSummary() {
    const images = this.extractAll();

    return {
      totalImages: images.length,
      totalSize: images.reduce((sum, img) => sum + (img.size || 0), 0),
      byPage: images.reduce((acc, img) => {
        acc[img.pageNumber] = (acc[img.pageNumber] || 0) + 1;
        return acc;
      }, {}),
      byFormat: images.reduce((acc, img) => {
        const format = img.format || 'unknown';
        acc[format] = (acc[format] || 0) + 1;
        return acc;
      }, {}),
      byColorSpace: images.reduce((acc, img) => {
        const cs = img.colorSpace || 'unknown';
        acc[cs] = (acc[cs] || 0) + 1;
        return acc;
      }, {}),
      images: images.map(img => ({
        name: img.name,
        page: img.pageNumber,
        dimensions: `${img.width}x${img.height}`,
        format: img.format,
        colorSpace: img.colorSpace,
        size: img.size,
      })),
    };
  }
}

export default ImageExtractor;
