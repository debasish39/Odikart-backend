// middleware/courierUploadMiddleware.js
// Secure, isolated upload pipeline for Courier photos and KYC documents.
// Requires: npm install file-type

import multer from "multer";
import cloudinary from "../config/cloudinary.js";
import { fileTypeFromBuffer } from "file-type";
import { randomUUID } from "node:crypto";

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB per file
const ALLOWED_FIELDS = new Set(["photo", "aadhaar", "drivingLicense"]);
const ALLOWED_IMAGE_TYPES = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: 3,
    fields: 20,
    fieldSize: 64 * 1024,
  },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_FIELDS.has(file.fieldname)) {
      return cb(new multer.MulterError("LIMIT_UNEXPECTED_FILE", file.fieldname));
    }

    // MIME type is only a preliminary check. The actual file signature is checked below.
    if (!ALLOWED_IMAGE_TYPES.has(file.mimetype)) {
      return cb(new Error("Only JPEG, PNG, and WebP image files are accepted."));
    }

    cb(null, true);
  },
}).fields([
  { name: "photo", maxCount: 1 },
  { name: "aadhaar", maxCount: 1 },
  { name: "drivingLicense", maxCount: 1 },
]);


const folderForField = (fieldname) => {
  switch (fieldname) {
    case "photo":
      return "eshop/courier/profile";
    case "aadhaar":
      return "eshop/courier/kyc/aadhaar";
    case "drivingLicense":
      return "eshop/courier/kyc/driving-license";
    default:
      throw new Error("Unsupported upload field");
  }
};


const uploadBufferToCloudinary = (buffer, options) =>
  new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: options.folder,
        resource_type: "image",
        public_id: options.publicId,
        overwrite: false,
        unique_filename: true,
        use_filename: false,
        allowed_formats: ["jpg", "jpeg", "png", "webp"],
      },
      (error, result) => {
        if (error) return reject(error);
        if (!result?.secure_url) {
          return reject(new Error("Cloudinary did not return a secure upload URL"));
        }
        resolve(result);
      },
    );

    stream.end(buffer);
  });


const safeDeleteCloudinaryAsset = async (publicId) => {
  try {
    if (publicId) {
      await cloudinary.uploader.destroy(publicId, { resource_type: "image" });
    }
  } catch {
    // Deliberately do not log document URLs, IDs, or raw Cloudinary errors here.
  }
};


const validateAndUploadFiles = async (req) => {
  const files = req.files || {};
  const uploadedAssets = [];


  // Validate signatures for every file before sending any of them to Cloudinary.
  for (const fieldname of Object.keys(files)) {
    if (!ALLOWED_FIELDS.has(fieldname)) {
      throw new Error("Unexpected upload field");
    }

    for (const file of files[fieldname] || []) {
      if (!Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
        throw new Error("Uploaded file is empty or invalid");
      }

      if (file.buffer.length > MAX_FILE_SIZE) {
        throw new Error("File exceeds the 5 MB limit");
      }

      const detected = await fileTypeFromBuffer(file.buffer);
      if (!detected || !ALLOWED_IMAGE_TYPES.has(detected.mime)) {
        throw new Error("File content is not a supported image");
      }

      // Require MIME declared by the client to match the detected signature.
      if (detected.mime !== file.mimetype) {
        throw new Error("File type does not match its content");
      }

      file.detectedMimeType = detected.mime;
      file.detectedExtension = ALLOWED_IMAGE_TYPES.get(detected.mime);
    }
  }


  try {
    for (const fieldname of Object.keys(files)) {
      for (const file of files[fieldname] || []) {
        const folder = folderForField(fieldname);
        const publicId = `courier_${fieldname}_${randomUUID()}`;
        const result = await uploadBufferToCloudinary(file.buffer, {
          folder,
          publicId,
        });

        uploadedAssets.push(result.public_id);

        // Preserve compatibility with controller getUploadedFileUrl(file), which reads file.path.
        file.path = result.secure_url;
        file.secure_url = result.secure_url;
        file.public_id = result.public_id;
        file.cloudinaryResourceType = result.resource_type;
        file.size = result.bytes;
      }
    }
  } catch (error) {
    // If a multi-file request partially uploaded, remove those assets to avoid orphaned KYC files.
    await Promise.all(uploadedAssets.map(safeDeleteCloudinaryAsset));
    throw error;
  }
};


const courierUpload = (req, res, next) => {
  memoryUpload(req, res, async (multerError) => {
    if (multerError) {
      const isLimit = multerError instanceof multer.MulterError;
      return res.status(isLimit ? 400 : 415).json({
        success: false,
        message: isLimit
          ? "Upload rejected. Check file count, field names, and the 5 MB per-file limit."
          : "Upload rejected. Only JPEG, PNG, and WebP images are accepted.",
      });
    }

    try {
      await validateAndUploadFiles(req);
      return next();
    } catch {
      return res.status(400).json({
        success: false,
        message: "Courier upload failed validation or cloud storage processing.",
      });
    }
  });
};


export default courierUpload;
