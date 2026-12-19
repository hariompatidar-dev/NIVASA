const User = require('../models/user.js');
const ExpressError = require('../utils/ExpressError.js');

module.exports.renderSignupForm = (req, res) => res.render('users/signup.ejs');

module.exports.signup = async (req, res, next) => {
  try {
    const { username, email, password } = req.validatedSignup;
    const newUser = new User({ email, username });
    const registeredUser = await User.register(newUser, password);
    req.login(registeredUser, (error) => {
      if (error) return next(error);
      req.flash('success', 'Welcome to NIVASA.');
      res.redirect('/account');
    });
  } catch (error) {
    if (error.name === 'UserExistsError' || error.code === 11000) {
      return next(new ExpressError(400, 'That username or email is already registered.'));
    }
    next(error);
  }
};

module.exports.renderLoginForm = (req, res) => res.render('users/login.ejs');

module.exports.login = (req, res) => {
  req.flash('success', 'Welcome back to NIVASA.');
  const destination = req.session.redirectUrl;
  let redirectUrl = '/listings';
  if (typeof destination === 'string') {
    try {
      const parsed = new URL(destination, 'http://nivasa.local');
      if (
        parsed.origin === 'http://nivasa.local' &&
        destination.startsWith('/') &&
        !destination.startsWith('//')
      ) {
        redirectUrl = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      }
    } catch {
      /* Keep the safe default route. */
    }
  }
  delete req.session.redirectUrl;
  res.redirect(redirectUrl);
};

module.exports.logout = (req, res, next) => {
  req.logout((logoutError) => {
    if (logoutError) return next(logoutError);
    req.session.regenerate((sessionError) => {
      if (sessionError) return next(sessionError);
      req.flash('success', 'You have signed out.');
      res.redirect('/');
    });
  });
};
