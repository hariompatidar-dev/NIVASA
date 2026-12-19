# NIVASA demo inventory

For demonstrations and browser QA in nivasa_test only. Asia, Europe, North America, Middle East and Africa, and Oceania and South America each have eight fictional properties (four sales and four monthly rentals). All 40 show **DEMO PROPERTY — ILLUSTRATIVE ONLY**. Approval makes them discoverable. Prices are examples and pins show approximate neighbourhood centres. These are not real offers. Favourites work, enquiries are disabled and the public owner is NIVASA Demo Collection.

## Preview and import

Supply MONGODB_TEST_URI through the process environment for the dedicated nivasa_test database. The script does not load environment files. Replace USERNAME with the exact username of an existing account with role user. That account manages the properties. No accounts are created or promoted.

```sh
npm run seed:demo -- --dry-run --owner-username=USERNAME
```

Omitting the mode also previews. An empty collection reports `valid: 40`, `wouldInsert: 40`, `wouldInsertApproved: 40`, `inserted: 0` and `skippedExisting: 0`. The approved count covers only new demo properties. Existing records keep their current moderation status. Ordinary owner submissions still require review.

Only when ready to populate the test database, run

```sh
npm run seed:demo -- --apply --owner-username=USERNAME
```

Apply creates a partial unique index on string demoSeedKey values and inserts missing documents. Repeating with the same owner skips all 40, preserving edits. A conflicting owner or real record stops the import. After an interruption preview again and rerun with the same owner. There is no reset.

## Units

INR, JPY, THB, SGD, IDR, GBP, EUR, CHF, USD, CAD, MXN, AED, SAR, OMR, ZAR, KES, MAD, EGP, AUD, NZD, BRL, ARS and CLP are supported. Select a currency for price comparisons. Legacy price links without a currency use INR. No exchange rates are applied. The historical areaSqFt field stores the amount in areaUnit (sqft by default or sqm). Area ranges match the chosen unit only.

## Photo manifest

These 960 px JPEGs in public/images/demo-properties are reused illustrations under the [Pexels license](https://www.pexels.com/license/). They do not depict the fictional homes or imply endorsement. The numeric filename links each image to its source. Keep credits with replacements. Local images have no Cloudinary filename or public ID.

| File         | Photographer and source                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| 3209045.jpg  | [Jason Boyd](https://www.pexels.com/photo/photo-of-living-room-3209045/)                                                   |
| 8824579.jpg  | [Dan Hadley](https://www.pexels.com/photo/living-room-of-a-house-8824579/)                                                 |
| 2343469.jpg  | [Alex Qian](https://www.pexels.com/photo/living-room-interior-2343469/)                                                    |
| 19980213.jpg | [Alex Tyson](https://www.pexels.com/photo/tv-and-mirror-in-living-room-19980213/)                                          |
| 18657168.jpg | [Stephen Leonardi](https://www.pexels.com/photo/modern-design-of-living-room-18657168/)                                    |
| 12002390.jpg | [Gustavo Galeano Maz](https://www.pexels.com/photo/couch-and-big-windows-in-living-room-12002390/)                         |
| 2988860.jpg  | [Terry Magallanes](https://www.pexels.com/photo/living-room-area-2988860/)                                                 |
| 1457842.jpg  | [Jean van der Meulen](https://www.pexels.com/photo/photo-of-living-room-1457842/)                                          |
| 8134745.jpg  | [Max Vakhtbovych](https://www.pexels.com/photo/a-modern-house-with-swimming-pool-8134745/)                                 |
| 20702842.jpg | [Alexander F Ungerer](https://www.pexels.com/photo/photo-of-the-exterior-of-a-modern-house-with-a-swimming-pool-20702842/) |
| 28915352.jpg | [Vero Benedini](https://www.pexels.com/photo/luxury-villa-with-pool-in-tropical-setting-28915352/)                         |
