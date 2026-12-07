
import multer from "multer";
import cloudinary from "../config/cloudinary.js";
import { fileTypeFromBuffer } from "file-type";
import { randomUUID } from "node:crypto";

const MAX_FILE_SIZE = 5 * 1024 * 1024;

const ALLOWED_IMAGE_TYPES = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

const UPLOAD_CONFIG = {
  photo: {
    folder: "eshop/courier/profile",
    deliveryType: "upload",
  },
  aadhaar: {
    folder: "eshop/courier/kyc/aadhaar",
    deliveryType: "authenticated",
  },
  drivingLicense: {
    folder: "eshop/courier/kyc/driving-license",
    deliveryType: "authenticated",
  },
};

/* =========================================
   CLOUDINARY UPLOAD
========================================= */

const uploadBufferToCloudinary = (buffer, options) => {
  return new Promise((resolve, reject) => {
    const uploadOptions = {
      folder: options.folder,
      resource_type: "image",
      type: options.deliveryType,
      public_id: `courier_${options.field}_${randomUUID()}`,
      overwrite: false,
      unique_filename: false,
      use_filename: false,
      format: options.extension,
    };

    const stream = cloudinary.uploader.upload_stream(
      uploadOptions,
      (error, result) => {
        if (error) {
          return reject(error);
        }

        if (!result?.public_id) {
          return reject(new Error("Cloudinary upload failed."));
        }

        resolve(result);
      },
    );

    stream.end(buffer);
  });
};

/* =========================================
   DELETE CLOUDINARY ASSET
========================================= */

export const deleteCloudinaryAsset = async (
  publicId,
  options = {},
) => {
  if (!publicId) return;

  try {
    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type: options.resourceType || "image",
      type: options.deliveryType || "upload",
      invalidate: true,
    });

    if (result?.result !== "ok" && result?.result !== "not found") {
      console.warn("Cloudinary asset deletion:", result?.result);
    }

    return result;
  } catch (error) {
    console.error(
      "Cloudinary cleanup failed:",
      error?.message,
    );

    return null;
  }
};

/* =========================================
   DELETE MULTIPLE UPLOADED ASSETS
========================================= */

export const cleanupUploadedAssets = async (assets = []) => {
  await Promise.all(
    assets.map((asset) =>
      deleteCloudinaryAsset(asset.publicId, {
        resourceType: asset.resourceType,
        deliveryType: asset.deliveryType,
      }),
    ),
  );
};

/* =========================================
   VALIDATE FILE CONTENT
========================================= */

const validateFiles = async (req, allowedFields) => {
  const files = req.files || {};
  const validatedFiles = [];

  for (const fieldname of Object.keys(files)) {
    if (!allowedFields.has(fieldname)) {
      throw new Error("Unexpected upload field.");
    }

    const fieldConfig = UPLOAD_CONFIG[fieldname];

    if (!fieldConfig) {
      throw new Error("Unsupported upload field.");
    }

    for (const file of files[fieldname] || []) {
      if (!Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
        throw new Error("Uploaded file is empty.");
      }

      if (file.buffer.length > MAX_FILE_SIZE) {
        throw new Error("Maximum file size is 5 MB.");
      }

      const detected = await fileTypeFromBuffer(file.buffer);

      if (!detected || !ALLOWED_IMAGE_TYPES.has(detected.mime)) {
        throw new Error(
          "Only valid JPEG, PNG and WebP images are accepted.",
        );
      }

      if (detected.mime !== file.mimetype) {
        throw new Error(
          "File type does not match its actual content.",
        );
      }

      validatedFiles.push({
        fieldname,
        file,
        extension: ALLOWED_IMAGE_TYPES.get(detected.mime),
        config: fieldConfig,
      });
    }
  }

  return validatedFiles;
};

/* =========================================
   UPLOAD VALIDATED FILES
========================================= */

const validateAndUploadFiles = async (req, allowedFields) => {
  const validatedFiles = await validateFiles(req, allowedFields);

  const uploadedAssets = [];

  try {
    for (const item of validatedFiles) {
      const { fieldname, file, extension, config } = item;

      const result = await uploadBufferToCloudinary(
        file.buffer,
        {
          field: fieldname,
          folder: config.folder,
          deliveryType: config.deliveryType,
          extension,
        },
      );

      const asset = {
        field: fieldname,
        publicId: result.public_id,
        format: result.format || extension,
        resourceType: result.resource_type || "image",
        deliveryType: config.deliveryType,
        bytes: result.bytes,
      };

      uploadedAssets.push(asset);

      // Attach Cloudinary metadata to the Multer file.
      file.public_id = asset.publicId;
      file.cloudinaryResourceType = asset.resourceType;
      file.cloudinaryDeliveryType = asset.deliveryType;
      file.cloudinaryFormat = asset.format;

      if (config.deliveryType === "authenticated") {
        // Never expose a public URL for KYC documents.
        file.path = "";
        file.secure_url = "";
      } else {
        // Existing profile-photo controller compatibility.
        file.path = result.secure_url || "";
        file.secure_url = result.secure_url || "";
      }
    }

    req.uploadedCloudinaryAssets = uploadedAssets;

    req.kycUploadedAssets = uploadedAssets.filter(
      (asset) => asset.deliveryType === "authenticated",
    );

    req.photoUploadedAssets = uploadedAssets.filter(
      (asset) => asset.field === "photo",
    );

    return uploadedAssets;
  } catch (error) {
    await cleanupUploadedAssets(uploadedAssets);
    throw error;
  }
};

/* =========================================
   CREATE SEPARATE MULTER MIDDLEWARE
========================================= */

const createCourierUploadMiddleware = ({
  allowedFields,
  maxFiles,
}) => {
  const allowedFieldSet = new Set(allowedFields);

  const uploadFields = allowedFields.map((field) => ({
    name: field,
    maxCount: 1,
  }));

  const memoryUpload = multer({
    storage: multer.memoryStorage(),

    limits: {
      fileSize: MAX_FILE_SIZE,
      files: maxFiles,
      fields: 20,
      fieldSize: 64 * 1024,
    },

    fileFilter: (req, file, cb) => {
      if (!allowedFieldSet.has(file.fieldname)) {
        return cb(
          new multer.MulterError(
            "LIMIT_UNEXPECTED_FILE",
            file.fieldname,
          ),
        );
      }

      // This is only an early check.
      // Actual file contents are checked using file-type below.
      if (!ALLOWED_IMAGE_TYPES.has(file.mimetype)) {
        return cb(
          new Error("Only JPEG, PNG and WebP images are accepted."),
        );
      }

      cb(null, true);
    },
  }).fields(uploadFields);

  return (req, res, next) => {
    memoryUpload(req, res, async (multerError) => {
      if (multerError) {
        const isLimit = multerError instanceof multer.MulterError;

        return res.status(isLimit ? 400 : 415).json({
          success: false,
          message: isLimit
            ? "Upload rejected. Check file count, fields and the 5 MB file limit."
            : "Only JPEG, PNG and WebP images are accepted.",
        });
      }

      try {
        await validateAndUploadFiles(req, allowedFieldSet);
        return next();
      } catch (error) {
        console.error(
          "Courier upload processing failed:",
          error?.message,
        );

        return res.status(400).json({
          success: false,
          message:
            error?.message || "Courier upload failed.",
        });
      }
    });
  };
};

/* =========================================
   PROFILE PHOTO UPLOAD
   Public Cloudinary delivery
========================================= */

export const courierProfileUpload = createCourierUploadMiddleware({
  allowedFields: ["photo"],
  maxFiles: 1,
});

/* =========================================
   KYC DOCUMENT UPLOAD
   Authenticated Cloudinary delivery
========================================= */

export const courierKycUpload = createCourierUploadMiddleware({
  allowedFields: ["aadhaar", "drivingLicense"],
  maxFiles: 2,
});

/* =========================================
   DEFAULT EXPORT
   Backward compatibility for older imports.

   IMPORTANT:
   Default middleware accepts profile photos only.
========================================= */

const courierUpload = courierProfileUpload;

export default courierUpload;
