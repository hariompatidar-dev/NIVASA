const cloudinary = require('cloudinary').v2;
const { createCloudinaryMulterStorage } = require('./utils/cloudinaryStorage.js');

cloudinary.config({
  cloud_name: process.env.CLOUD_NAME,
  api_key: process.env.CLOUD_API_KEY,
  api_secret: process.env.CLOUD_API_SECRET,
});

const storage = createCloudinaryMulterStorage({
  cloudinary: cloudinary,
  params: {
    folder: 'nivasa_properties',
    allowed_formats: ['png', 'jpg', 'jpeg', 'webp'],
    resource_type: 'image',
  },
});

module.exports = {
  cloudinary,
  storage,
};
