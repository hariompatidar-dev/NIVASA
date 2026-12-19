const express = require('express');
const Joi = require('joi');
const router = express.Router();
const wrapAsync = require('../utils/wrapAsync.js');
const passport = require('passport');
const ExpressError = require('../utils/ExpressError.js');
const { saveRedirectUrl } = require('../authMiddleware.js');
const userController = require('../controllers/users.js');

const signupSchema = Joi.object({
  username: Joi.string().trim().alphanum().min(3).max(30).required(),
  email: Joi.string()
    .trim()
    .email({ tlds: { allow: false } })
    .max(254)
    .required(),
  password: Joi.string().min(10).max(128).required(),
}).required();
const loginSchema = Joi.object({
  username: Joi.string().trim().min(1).max(64).required(),
  password: Joi.string().min(1).max(128).required(),
}).required();

const validateSignup = (req, res, next) => {
  const { error, value } = signupSchema.validate(
    {
      username: req.body?.username,
      email: req.body?.email,
      password: req.body?.password,
    },
    { abortEarly: false },
  );
  if (error)
    return next(
      new ExpressError(
        400,
        'Enter a username, valid email and password of at least 10 characters.',
      ),
    );
  req.validatedSignup = value;
  next();
};

const validateLogin = (req, res, next) => {
  const { error, value } = loginSchema.validate({
    username: req.body?.username,
    password: req.body?.password,
  });
  if (error) {
    req.flash('error', 'Enter your username and password to sign in.');
    return res.redirect('/login');
  }
  req.body.username = value.username;
  next();
};

router.get('/signup', userController.renderSignupForm);
router.post('/signup', validateSignup, wrapAsync(userController.signup));
router.get('/login', userController.renderLoginForm);
router.post(
  '/login',
  validateLogin,
  saveRedirectUrl,
  passport.authenticate('local', {
    failureRedirect: '/login',
    failureFlash: 'Check your username and password and try again.',
  }),
  userController.login,
);
router.post(
  '/logout',
  (req, res, next) => {
    if (!req.isAuthenticated?.()) return res.redirect('/login');
    next();
  },
  userController.logout,
);

module.exports = router;
