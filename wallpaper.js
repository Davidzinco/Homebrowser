(function (global) {
  "use strict";

  var DB_NAME = "homebrowser.wallpaper.v1";
  var DB_VERSION = 1;
  var STORE_NAME = "wallpaper";
  var RECORD_KEY = "current";

  var MAX_BYTES = 15 * 1024 * 1024;
  var MAX_PIXELS = 50000000;
  var MAX_DIMENSION = 16384;

  var ALLOWED_INPUT_MIMES = {
    "image/jpeg": true,
    "image/jpg": true,
    "image/png": true,
    "image/webp": true,
    "image/avif": true
  };

  var PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  var ERR_NOT_FILE = "Please select an image file.";
  var ERR_EMPTY_FILE = "Selected image file is empty.";
  var ERR_TOO_LARGE = "Image file is too large. Maximum size is 15 MB.";
  var ERR_READ_FAILED = "Could not read image file. Try selecting it again.";
  var ERR_UNSUPPORTED = "Unsupported image format. Use a static JPG, WebP, PNG, or AVIF file.";
  var ERR_ANIMATED = "Animated images are not supported. Use a static JPG, WebP, PNG, or AVIF file.";
  var ERR_DECODE_FAILED = "Could not decode image. Choose a valid JPG, WebP, PNG, or AVIF file.";
  var ERR_TOO_MANY_PIXELS = "Image resolution is too high. Use an image up to 50 megapixels (16384 px max side).";
  var ERR_NO_DECODER = "Image validation is not supported in this browser.";

  // Serialize store operations so overlapping save/load/clear calls settle in order.
  var opQueue = Promise.resolve();

  function enqueue(task) {
    var next = opQueue.then(task);
    opQueue = next.catch(function () {});
    return next;
  }

  function isBlob(value) {
    if (!value || typeof value !== "object") {
      return false;
    }
    if (typeof Blob !== "undefined" && value instanceof Blob) {
      return true;
    }
    var tag = Object.prototype.toString.call(value);
    return (
      (tag === "[object Blob]" || tag === "[object File]") &&
      typeof value.size === "number" &&
      typeof value.slice === "function"
    );
  }

  function normalizeMime(type) {
    if (typeof type !== "string") {
      return "";
    }
    return type.split(";")[0].trim().toLowerCase();
  }

  function readU16BE(bytes, off) {
    return (bytes[off] << 8) | bytes[off + 1];
  }

  function readU32BE(bytes, off) {
    return bytes[off] * 0x1000000 + ((bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]);
  }

  function readU32LE(bytes, off) {
    return bytes[off] + (bytes[off + 1] << 8) + (bytes[off + 2] << 16) + bytes[off + 3] * 0x1000000;
  }

  function readU24LE(bytes, off) {
    return bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16);
  }

  function ascii4(bytes, off) {
    return String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
  }

  function matchesBytes(bytes, off, seq) {
    if (off + seq.length > bytes.length) {
      return false;
    }
    for (var i = 0; i < seq.length; i += 1) {
      if (bytes[off + i] !== seq[i]) {
        return false;
      }
    }
    return true;
  }

  function checkDimensions(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new Error(ERR_DECODE_FAILED);
    }
    if (width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) {
      throw new Error(ERR_TOO_MANY_PIXELS);
    }
  }

  function inspectPng(bytes) {
    if (bytes.length < 33 || ascii4(bytes, 12) !== "IHDR") {
      throw new Error(ERR_DECODE_FAILED);
    }
    var ihdrLen = readU32BE(bytes, 8);
    if (ihdrLen !== 13) {
      throw new Error(ERR_DECODE_FAILED);
    }
    checkDimensions(readU32BE(bytes, 16), readU32BE(bytes, 20));

    var offset = 33;
    var seenIdat = false;
    while (offset + 8 <= bytes.length) {
      var chunkLen = readU32BE(bytes, offset);
      var chunkType = ascii4(bytes, offset + 4);
      if (chunkType === "acTL") {
        throw new Error(ERR_ANIMATED);
      }
      if (chunkType === "IDAT") {
        seenIdat = true;
        break;
      }
      if (chunkType === "IEND") {
        break;
      }
      if (chunkLen > 0x7fffffff || offset + 12 + chunkLen > bytes.length) {
        throw new Error(ERR_DECODE_FAILED);
      }
      offset += 12 + chunkLen;
    }

    if (!seenIdat) {
      throw new Error(ERR_DECODE_FAILED);
    }
    return "image/png";
  }

  function inspectWebp(bytes) {
    var offset = 12;
    var hasDims = false;
    var hasImageChunk = false;

    while (offset + 8 <= bytes.length) {
      var fourCC = ascii4(bytes, offset);
      var chunkSize = readU32LE(bytes, offset + 4);
      var dataOffset = offset + 8;

      if (fourCC === "ANIM" || fourCC === "ANMF") {
        throw new Error(ERR_ANIMATED);
      }
      if (dataOffset + chunkSize > bytes.length) {
        break;
      }

      if (fourCC === "VP8X") {
        if (chunkSize < 10) {
          throw new Error(ERR_DECODE_FAILED);
        }
        if ((bytes[dataOffset] & 0x02) !== 0) {
          throw new Error(ERR_ANIMATED);
        }
        checkDimensions(
          readU24LE(bytes, dataOffset + 4) + 1,
          readU24LE(bytes, dataOffset + 7) + 1
        );
        hasDims = true;
        hasImageChunk = true;
      } else if (fourCC === "VP8 ") {
        hasImageChunk = true;
        if (
          !hasDims &&
          chunkSize >= 10 &&
          (bytes[dataOffset] & 0x01) === 0 &&
          bytes[dataOffset + 3] === 0x9d &&
          bytes[dataOffset + 4] === 0x01 &&
          bytes[dataOffset + 5] === 0x2a
        ) {
          checkDimensions(
            (bytes[dataOffset + 6] | (bytes[dataOffset + 7] << 8)) & 0x3fff,
            (bytes[dataOffset + 8] | (bytes[dataOffset + 9] << 8)) & 0x3fff
          );
          hasDims = true;
        }
      } else if (fourCC === "VP8L") {
        hasImageChunk = true;
        if (!hasDims && chunkSize >= 5 && bytes[dataOffset] === 0x2f) {
          var bits = readU32LE(bytes, dataOffset + 1);
          checkDimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
          hasDims = true;
        }
      }

      offset = dataOffset + chunkSize + (chunkSize & 1);
    }

    if (!hasImageChunk) {
      throw new Error(ERR_DECODE_FAILED);
    }
    return "image/webp";
  }

  function inspectJpeg(bytes) {
    var offset = 2;
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) {
        break;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= bytes.length) {
        break;
      }
      var marker = bytes[offset];
      offset += 1;

      if (marker === 0x00) {
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) {
        break;
      }
      if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
        continue;
      }
      if (offset + 2 > bytes.length) {
        break;
      }
      var segLen = readU16BE(bytes, offset);
      if (segLen < 2) {
        throw new Error(ERR_DECODE_FAILED);
      }

      var isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7 && offset + 7 <= bytes.length) {
        var h = readU16BE(bytes, offset + 3);
        var w = readU16BE(bytes, offset + 5);
        if (w > 0 && h > 0) {
          checkDimensions(w, h);
        }
      }
      offset += segLen;
    }
    return "image/jpeg";
  }

  function readIsoBoxHeader(bytes, offset, limit) {
    if (offset + 8 > limit) {
      return null;
    }
    var size = readU32BE(bytes, offset);
    var type = ascii4(bytes, offset + 4);
    var headerSize = 8;
    if (size === 1) {
      if (offset + 16 > limit) {
        return null;
      }
      size = readU32BE(bytes, offset + 8) * 4294967296 + readU32BE(bytes, offset + 12);
      headerSize = 16;
    } else if (size === 0) {
      size = limit - offset;
    }
    if (size < headerSize || offset + size > limit) {
      return null;
    }
    return {
      type: type,
      dataOffset: offset + headerSize,
      end: offset + size
    };
  }

  function inspectAvifIpco(bytes, start, end) {
    var offset = start;
    while (offset < end) {
      var box = readIsoBoxHeader(bytes, offset, end);
      if (!box) {
        return;
      }
      if (box.type === "ispe" && box.end - box.dataOffset >= 12) {
        checkDimensions(
          readU32BE(bytes, box.dataOffset + 4),
          readU32BE(bytes, box.dataOffset + 8)
        );
      }
      offset = box.end;
    }
  }

  function inspectAvifMeta(bytes, start, end) {
    var offset = start + 4; // Skip FullBox version and flags.
    while (offset < end) {
      var box = readIsoBoxHeader(bytes, offset, end);
      if (!box) {
        return;
      }
      if (box.type === "iprp") {
        var iprpOffset = box.dataOffset;
        while (iprpOffset < box.end) {
          var child = readIsoBoxHeader(bytes, iprpOffset, box.end);
          if (!child) {
            return;
          }
          if (child.type === "ipco") {
            inspectAvifIpco(bytes, child.dataOffset, child.end);
          }
          iprpOffset = child.end;
        }
      }
      offset = box.end;
    }
  }

  function inspectAvif(bytes) {
    var ftyp = readIsoBoxHeader(bytes, 0, bytes.length);
    if (!ftyp || ftyp.type !== "ftyp" || ftyp.end < 16) {
      throw new Error(ERR_UNSUPPORTED);
    }

    var majorBrand = ascii4(bytes, 8);
    var hasAvif = majorBrand === "avif";
    var isAnimatedBrand = majorBrand === "avis" || majorBrand === "msf1";

    for (var pos = 16; pos + 4 <= ftyp.end; pos += 4) {
      var brand = ascii4(bytes, pos);
      if (brand === "avif") {
        hasAvif = true;
      } else if (brand === "avis" || brand === "msf1") {
        isAnimatedBrand = true;
      }
    }

    if (!hasAvif) {
      throw new Error(ERR_UNSUPPORTED);
    }
    if (isAnimatedBrand) {
      throw new Error(ERR_ANIMATED);
    }

    var offset = ftyp.end;
    while (offset < bytes.length) {
      var box = readIsoBoxHeader(bytes, offset, bytes.length);
      if (!box) {
        break;
      }
      if (box.type === "moov" || box.type === "moof") {
        throw new Error(ERR_ANIMATED);
      }
      if (box.type === "meta") {
        inspectAvifMeta(bytes, box.dataOffset, box.end);
      }
      offset = box.end;
    }

    return "image/avif";
  }

  function detectStaticMime(bytes) {
    if (matchesBytes(bytes, 0, PNG_SIGNATURE)) {
      return inspectPng(bytes);
    }
    if (bytes.length >= 12 && ascii4(bytes, 0) === "RIFF" && ascii4(bytes, 8) === "WEBP") {
      return inspectWebp(bytes);
    }
    if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return inspectJpeg(bytes);
    }
    if (bytes.length >= 16 && ascii4(bytes, 4) === "ftyp") {
      return inspectAvif(bytes);
    }
    throw new Error(ERR_UNSUPPORTED);
  }

  function readBlobBytes(blob) {
    if (typeof blob.arrayBuffer === "function") {
      return blob.arrayBuffer().then(
        function (buf) {
          return new Uint8Array(buf);
        },
        function () {
          throw new Error(ERR_READ_FAILED);
        }
      );
    }
    if (typeof FileReader === "function") {
      return new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () {
          resolve(new Uint8Array(reader.result));
        };
        reader.onerror = function () {
          reject(new Error(ERR_READ_FAILED));
        };
        reader.readAsArrayBuffer(blob);
      });
    }
    return Promise.reject(new Error(ERR_READ_FAILED));
  }

  function decodeImageBitmap(blob) {
    if (global && typeof global.createImageBitmap === "function") {
      return global.createImageBitmap(blob);
    }
    if (typeof createImageBitmap === "function") {
      return createImageBitmap(blob);
    }
    return Promise.reject(new Error(ERR_NO_DECODER));
  }

  function verifyDecodable(blob) {
    return decodeImageBitmap(blob).then(
      function (bitmap) {
        try {
          if (!bitmap || typeof bitmap.width !== "number" || typeof bitmap.height !== "number") {
            throw new Error(ERR_DECODE_FAILED);
          }
          checkDimensions(bitmap.width, bitmap.height);
        } finally {
          if (bitmap && typeof bitmap.close === "function") {
            try {
              bitmap.close();
            } catch (_) {}
          }
        }
      },
      function (err) {
        if (err && err.message === ERR_NO_DECODER) {
          throw err;
        }
        throw new Error(ERR_DECODE_FAILED);
      }
    );
  }

  function getIndexedDB() {
    try {
      if (global && global.indexedDB) {
        return global.indexedDB;
      }
      if (typeof indexedDB !== "undefined") {
        return indexedDB;
      }
    } catch (_) {
      return null;
    }
    return null;
  }

  function mapStorageError(err) {
    var name = err && err.name ? err.name : "";
    if (name === "QuotaExceededError") {
      return new Error("Not enough browser storage space to save this wallpaper.");
    }
    if (name === "SecurityError" || name === "InvalidStateError") {
      return new Error("Browser storage access was denied. Check site or extension permissions.");
    }
    if (name === "AbortError") {
      return new Error("Wallpaper storage operation was interrupted. Try again.");
    }
    return new Error("Could not access wallpaper storage. Try again.");
  }

  function openDatabase() {
    var idb = getIndexedDB();
    if (!idb || typeof idb.open !== "function") {
      return Promise.reject(new Error("Wallpaper storage is unavailable in this browser."));
    }

    return new Promise(function (resolve, reject) {
      var req;
      try {
        req = idb.open(DB_NAME, DB_VERSION);
      } catch (err) {
        reject(mapStorageError(err));
        return;
      }

      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onblocked = function () {
        reject(new Error("Wallpaper storage is busy. Close other tabs and try again."));
      };
      req.onerror = function () {
        reject(mapStorageError(req.error));
      };
      req.onsuccess = function () {
        var db = req.result;
        db.onversionchange = function () {
          try {
            if (typeof db.close === "function") {
              db.close();
            }
          } catch (_) {}
        };
        resolve(db);
      };
    });
  }

  function withStore(mode, runRequest) {
    return openDatabase().then(function (db) {
      return new Promise(function (resolve, reject) {
        var settled = false;
        var resultValue;

        function finish(err) {
          if (settled) {
            return;
          }
          settled = true;
          try {
            if (typeof db.close === "function") {
              db.close();
            }
          } catch (_) {}
          if (err) {
            reject(err);
          } else {
            resolve(resultValue);
          }
        }

        try {
          var tx = db.transaction(STORE_NAME, mode);
          var store = tx.objectStore(STORE_NAME);
          var req = runRequest(store);

          tx.oncomplete = function () {
            finish(null);
          };
          tx.onerror = function () {
            finish(mapStorageError(tx.error || req.error));
          };
          tx.onabort = function () {
            finish(mapStorageError(tx.error || req.error));
          };
          req.onsuccess = function () {
            resultValue = req.result;
          };
          req.onerror = function () {
            finish(mapStorageError(req.error || tx.error));
          };
        } catch (err) {
          finish(mapStorageError(err));
        }
      });
    });
  }

  function makeStoredBlob(bytes, mime, fallback) {
    var BlobCtor = global && typeof global.Blob === "function"
      ? global.Blob
      : (typeof Blob === "function" ? Blob : null);
    if (BlobCtor) {
      return new BlobCtor([bytes], { type: mime });
    }
    return fallback.slice(0, fallback.size, mime);
  }

  function save(file) {
    return enqueue(function () {
      if (!isBlob(file)) {
        return Promise.reject(new Error(ERR_NOT_FILE));
      }
      if (!Number.isFinite(file.size) || file.size <= 0) {
        return Promise.reject(new Error(ERR_EMPTY_FILE));
      }
      if (file.size > MAX_BYTES) {
        return Promise.reject(new Error(ERR_TOO_LARGE));
      }

      var declaredMime = normalizeMime(file.type);
      if (declaredMime && !Object.prototype.hasOwnProperty.call(ALLOWED_INPUT_MIMES, declaredMime)) {
        return Promise.reject(new Error(ERR_UNSUPPORTED));
      }

      return readBlobBytes(file).then(function (bytes) {
        if (bytes.length <= 0) {
          throw new Error(ERR_EMPTY_FILE);
        }
        if (bytes.length > MAX_BYTES) {
          throw new Error(ERR_TOO_LARGE);
        }

        var canonicalMime = detectStaticMime(bytes);
        var blob = makeStoredBlob(bytes, canonicalMime, file);

        return verifyDecodable(blob).then(function () {
          return withStore("readwrite", function (store) {
            return store.put(blob, RECORD_KEY);
          }).then(function () {
            return blob;
          });
        });
      });
    });
  }

  function load() {
    return enqueue(function () {
      return withStore("readonly", function (store) {
        return store.get(RECORD_KEY);
      }).then(function (result) {
        return isBlob(result) && result.size > 0 ? result : null;
      });
    });
  }

  function clear() {
    return enqueue(function () {
      return withStore("readwrite", function (store) {
        return store.clear();
      }).then(function () {
        return undefined;
      });
    });
  }

  global.WallpaperStore = {
    save: save,
    load: load,
    clear: clear
  };
})(typeof window !== "undefined" ? window : globalThis);
