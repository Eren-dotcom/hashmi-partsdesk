// ── Catalogue fixture for the A–Z mock run ───────────────────────────────────
// Same rows and the same sparse-schema shape as the shipped DB suite
// (tests/run-db-tests.cjs), so the mock run exercises the catalogue with the
// SAME fixture the product tests use — plus one junk-named row (id 15) that
// proves junk never surfaces in search, related or alternates.
//
// The real catalogue (106,227 rows) is NOT in this repo — `assets/catalogue.db.gz`
// is a 609-byte placeholder. Nothing here is ever quoted as real catalogue data.

'use strict';

const path = require('path');
const Database = require(path.join(__dirname, '..', '..', 'node_modules', 'better-sqlite3'));

function build(file) {
  const fx = new Database(file);
  fx.exec(`
    CREATE TABLE parts (id INTEGER PRIMARY KEY, title TEXT, manufacturer TEXT, category TEXT, oem_number TEXT, part_no TEXT, ean TEXT, price REAL, mrp REAL, image_url TEXT, source TEXT, fitment TEXT, description TEXT, year_from INTEGER, year_to INTEGER, fuel TEXT, hindi_alias TEXT, verified_rank INTEGER, hsn TEXT, unit TEXT);
    CREATE TABLE vehicles (id INTEGER PRIMARY KEY, manufacturer TEXT, model_name TEXT, year TEXT, engine TEXT, fuel TEXT, year_from INTEGER, year_to INTEGER);
    CREATE TABLE compat (parts_id INTEGER, vehicle_id INTEGER, year_from INTEGER, year_to INTEGER);
    CREATE VIRTUAL TABLE parts_fts USING fts5(title, manufacturer, oem_number, part_no, content='parts', content_rowid='id');
  `);
  const insP = fx.prepare('INSERT INTO parts (id,title,manufacturer,category,oem_number,part_no,ean,price,mrp,image_url,source,fitment,description) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
  [
    [1, 'Brake Pad Set Front', 'Bosch', 'Brakes', '55810-63J00', 'BP-1001', '8901234567890', 850, 1100, 'https://img.test/bp1.jpg', 'fixture', 'Swift 2011-2023', 'OEM quality brake pads'],
    [2, 'Brake Pad Set Front', 'TVS', 'Brakes', '55810-63J01', 'BP-1002', '8901234567891', 720, 999, '', 'fixture', 'Swift', 'Alternate brand brake pads'],
    [3, 'Shock Absorber Front', 'Gabriel', 'Suspension', '54660-1R000', 'SH-3001', '8901234567892', 2400, 3100, '', 'fixture', 'Creta', 'Front gas shock absorber'],
    [4, 'Shock Absorber Rear', 'Gabriel', 'Suspension', '54660-1R100', 'SH-3002', '', 2300, 2950, '', 'fixture', 'Creta', 'Rear shock absorber'],
    [5, 'Clutch Plate Set', 'Valeo', 'Clutch', '31250-63J21', 'CL-5001', '', 4500, 5600, '', 'fixture', 'i20 Swift Dzire', 'Clutch plate kit'],
    [6, 'Air Filter', 'Bosch', 'Filters', '17801-63J00', 'AF-7001', '', 420, 550, '', 'fixture', 'Baleno Swift', 'Engine air filter'],
    [7, 'Headlight Assy Left', 'Lumax', 'Lighting', '35170-4L000', 'HL-9001', '', 1800, 2400, '', 'fixture', 'Creta', 'Left headlight'],
    [8, 'Battery 12V 65Ah', 'Exide', 'Electrical', '56500-1R000', 'BT-8001', '', 6200, 8100, '', 'fixture', 'Creta Innova Nexon', 'Sealed battery'],
    [9, 'Wiper Blade', 'Bosch', 'Wipers', '85210-0K010', 'WB-9001', '', 350, 470, '', 'fixture', 'Zest', 'Wiper blade'],
    [10, 'Spark Plug', 'NGK', 'Ignition', '98079-56855', 'SP-1101', '', 280, 360, '', 'fixture', 'Sonet', 'Iridium spark plug'],
    [11, 'Radiator', 'Valeo', 'Cooling', '16400-63J01', 'RAD-1201', '', 5200, 6400, '', 'fixture', 'Swift 2011-2023', 'Engine radiator'],
  ].forEach((r) => insP.run(...r));
  const insUp = fx.prepare('INSERT INTO parts (id,title,manufacturer,category,oem_number,part_no,ean,price,mrp,image_url,source,fitment,description,year_from,year_to,fuel,hindi_alias,verified_rank,hsn,unit) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  insUp.run(12, 'LED Headlamp Bulb', 'Philips', 'Upgrades', 'LED-LED12', 'LED12', '8801234567812', 900, 1200, '', 'fixture', '', 'LED headlamp bulb', 2020, 2024, 'Petrol', 'हेडलाइट बल्ब', 2, '8512', 'pcs');
  insUp.run(13, 'Diesel Fuel Filter', 'Bosch', 'Upgrades', 'DF-1301', 'DF1301', '', 650, 800, '', 'fixture', '', 'Diesel fuel filter', 2015, 2020, 'Diesel', 'डीजल फिल्टर', 0, '8421', 'pcs');
  insUp.run(14, 'Verified Brake Disc', 'Brembo', 'Upgrades', 'VB-1401', 'VB1401', '', 2100, 2600, '', 'fixture', '', 'Verified brake disc', 2016, 2023, '', '', 3, '', 'pcs');
  // Junk-named row (audit): must never be surfaced as a real match.
  insUp.run(15, '.Box Assy', 'Local', 'Brakes', '', '.BOX1', '', 90, 120, '', 'fixture', 'Swift', 'Air box assy fragment', null, null, '', '', 0, '', 'pcs');

  const insV = fx.prepare('INSERT INTO vehicles VALUES (?,?,?,?,?,?,?,?)');
  [
    [1, 'Maruti Suzuki', 'Swift', '2011-2023', '1.2L Petrol', 'Petrol', 2011, 2023],
    [2, 'Hyundai', 'Creta', '2015-2024', '1.5L Petrol', 'Petrol', 2015, 2024],
    [3, 'Hyundai', 'i20', '2014-2023', '1.2L Petrol', 'Petrol', 2014, 2023],
    [4, 'Maruti Suzuki', 'Baleno', '2015-2024', '1.2L Petrol', 'Petrol', 2015, 2024],
    [5, 'Toyota', 'Innova', '2016-2024', '2.4L Diesel', 'Diesel', 2016, 2024],
    [6, 'Tata', 'Nexon', '2017-2024', '1.2L Petrol', 'Petrol', 2017, 2024],
    [7, 'TestMotors', 'Zest', '', '1.0L Petrol', 'Petrol', null, null],
    [8, 'Kia', 'Sonet', '', '1.0L Turbo', 'Petrol', 2016, 2019],
  ].forEach((r) => insV.run(...r));

  const insC = fx.prepare('INSERT INTO compat VALUES (?,?,?,?)');
  [[1, 1, null, null], [2, 1, null, null], [3, 2, null, null], [4, 2, null, null],
    [5, 3, null, null], [5, 1, null, null], [6, 4, null, null], [6, 1, null, null],
    [7, 2, null, null], [8, 2, null, null], [8, 5, null, null], [8, 6, null, null],
    [9, 7, 2018, 2020], [10, 8, null, null], [11, 1, null, null]].forEach((r) => insC.run(...r));

  fx.exec("INSERT INTO parts_fts(parts_fts) VALUES('rebuild')");
  fx.close();
}

module.exports = { build };
