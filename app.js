require('dotenv').config();

const express = require('express');
const app = express();
const mongoose = require('mongoose');
const path = require('path');
const methodOverride = require('method-override');
const ejsMate = require('ejs-mate');
const session = require('express-session');
const { MongoStore } = require('connect-mongo');
const flash = require('connect-flash');
const passport = require('passport');
const LocalStrategy = require('passport-local');
const User = require('./models/user.js');
const ExpressError = require('./utils/ExpressError.js');
const { csrfProtection, setCsrfToken } = require('./authMiddleware.js');
const {
  markPropertyUploadError,
  propertyUploadCategory,
  propertyUploadResponse,
  logPropertyUploadError,
} = require('./utils/propertyUploadErrors.js');

const listingRouter = require('./routes/listing.js');
const reviewRouter = require('./routes/review.js');
const userRouter = require('./routes/user.js');
const accountRouter = require('./routes/account.js');
const favouriteRouter = require('./routes/favourite.js');
const enquiryRouter = require('./routes/enquiry.js');
const adminRouter = require('./routes/admin.js');

const dbUrl = process.env.ATLASDB_URL;
const sessionSecret = process.env.SESSION_SECRET;
const sessionStoreSecret = process.env.SESSION_STORE_SECRET || sessionSecret;
const isProduction = process.env.NODE_ENV === 'production';

if (!dbUrl || !sessionSecret || sessionSecret.length < 32 || sessionStoreSecret.length < 32) {
  throw new Error(
    'Set ATLASDB_URL and strong session secrets of at least 32 characters before starting NIVASA.',
  );
}

Object.assign(app.locals, require('./utils/currency.js'));
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.engine('ejs', ejsMate);
if (isProduction) app.set('trust proxy', 1);

app.use(express.urlencoded({ extended: true, limit: '64kb', parameterLimit: 100 }));
app.use(methodOverride((req) => req.query?._method || req.body?._method));
app.use(express.static(path.join(__dirname, 'public')));

const store = MongoStore.create({
  mongoUrl: dbUrl,
  crypto: { secret: sessionStoreSecret },
  touchAfter: 24 * 60 * 60,
});
store.on('error', () => {
  console.error('MongoDB session storage reported an error.');
});

app.use(
  session({
    store,
    name: 'nivasa.sid',
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProduction,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  }),
);
app.use(flash());
app.use(passport.initialize());
app.use(passport.session());
passport.use(new LocalStrategy(User.authenticate()));
passport.serializeUser(User.serializeUser());
passport.deserializeUser(User.deserializeUser());

app.use((req, res, next) => {
  res.locals.success = req.flash('success');
  res.locals.error = req.flash('error');
  res.locals.currUser = req.user;
  next();
});
app.use(setCsrfToken);
app.use(csrfProtection);

app.get('/buy', (req, res) => res.redirect('/listings?listingType=sale'));
app.get('/rent', (req, res) => res.redirect('/listings?listingType=rent'));

app.get('/', async (req, res, next) => {
  try {
    const Listing = require('./models/listing.js');
    const { publicNivasaListingPipeline } = require('./utils/listingVisibility.js');
    const featuredDocuments = await Listing.aggregate([
      ...publicNivasaListingPipeline({ isFeatured: true }),
      { $sort: { createdAt: -1 } },
      { $limit: 6 },
    ]);
    const featuredListings = await Listing.populate(featuredDocuments, { path: 'owner', select: 'username' });
    const recentDocuments = await Listing.aggregate([
      ...publicNivasaListingPipeline(
        featuredListings.length
          ? { _id: { $nin: featuredListings.map((listing) => listing._id) } }
          : {},
      ),
      { $sort: { createdAt: -1 } },
      { $limit: 6 },
    ]);
    const recentListings = await Listing.populate(recentDocuments, { path: 'owner', select: 'username' });
    const { getFavouriteIds } = require('./utils/propertyCards.js');
    const favouriteIds = await getFavouriteIds(req.user?._id);
    res.render('home.ejs', { featuredListings, recentListings, favouriteIds });
  } catch (error) {
    next(error);
  }
});

app.use('/listings/:id/reviews', reviewRouter);
app.use('/listings', listingRouter);
app.use('/account', accountRouter);
app.use('/admin', adminRouter);
app.use('/', favouriteRouter);
app.use('/', enquiryRouter);
app.use('/', userRouter);

app.use((req, res, next) => next(new ExpressError(404, 'Page not found.')));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (req.propertyUploadWorkflow && !propertyUploadCategory(err)) {
    const category = err.name === 'ValidationError'
      ? 'property-persistence'
      : Number(err.statusCode || err.status) >= 400 && Number(err.statusCode || err.status) < 500
        ? 'listing-validation'
        : 'property-persistence';
    markPropertyUploadError(err, category);
  }
  logPropertyUploadError(err, { isProduction });

  let statusCode = Number(err.statusCode || err.status) || 500;
  let message = err.message || 'Something went wrong.';
  if (propertyUploadCategory(err)) {
    ({ statusCode, message } = propertyUploadResponse(err));
  } else if (err.name === 'CastError') {
    statusCode = 404;
    message = 'The requested record was not found.';
  } else if (err.name === 'ValidationError' || err.name === 'JoiError') {
    statusCode = 400;
  } else if (err.name === 'MulterError') {
    statusCode = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Each image must be 8 MB or smaller.'
        : 'The uploaded images could not be accepted.';
  }
  if (statusCode >= 500 && !propertyUploadCategory(err)) {
    message = 'Something went wrong. Please try again.';
  }
  res.status(statusCode).render('error.ejs', { message });
});

async function startServer() {
  await mongoose.connect(dbUrl);
  const port = Number(process.env.PORT) || 8080;
  return app.listen(port, () => console.log(`NIVASA is listening on port ${port}.`));
}

if (require.main === module) {
  startServer().catch(() => {
    console.error(
      'NIVASA could not connect to MongoDB. Check ATLASDB_URL and database availability.',
    );
    process.exitCode = 1;
  });
}

module.exports = { app, startServer };
