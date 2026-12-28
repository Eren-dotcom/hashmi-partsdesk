// ── Seed reference catalog ─────────────────────────────────────────────────────
// 1000+ COMMON Indian car parts as REFERENCE rows so catalog search works
// offline from day one. Honesty rules (do not break):
//   * source = 'seed' on every row; the UI labels them SEED · REFERENCE.
//   * NO fabricated OEM numbers, SKUs, barcodes or prices — code/oem/sku are
//     blank and price is 0. Users confirm exact fitment/OEM with their
//     supplier before ordering; inventory prices are set by the user in the
//     Add-to-Inventory review.
//   * Brand NAMES only (no logos). Generic part names + category + fitment
//     model groups a part type is commonly listed for.
//   * Deterministic IDs (seed-<hash>) so two phones seeding independently
//     produce the SAME rows and sync converges instead of duplicating.
//   * Hindi alias is part of the name ("Brake Pad Set · ब्रेक पैड") so Hindi
//     search hits the same rows (see searchCatalog in db.ts).
// Installed once (flag in settings); clear-seed soft-deletes and does NOT
// resurrect on restart — only an explicit Re-seed tap brings rows back.

export interface SeedCatalogRow {
  id: string;
  name: string;
  brand: string;
  category: string;
  fitment: string;
  description: string;
}

const GROUPS: Record<string, string[]> = {
  marutiHatch: ['Maruti Swift', 'Maruti Baleno', 'Maruti Alto', 'Maruti WagonR', 'Maruti Dzire'],
  marutiSuv: ['Maruti Brezza', 'Maruti Ertiga', 'Maruti S-Cross', 'Maruti XL6'],
  hyundaiKia: ['Hyundai i20', 'Hyundai Creta', 'Hyundai Venue', 'Hyundai Aura', 'Kia Seltos'],
  tata: ['Tata Nexon', 'Tata Punch', 'Tata Tiago', 'Tata Tigor', 'Tata Safari'],
  mahindra: ['Mahindra Scorpio', 'Mahindra XUV700', 'Mahindra Bolero', 'Mahindra Thar'],
  hondaToyota: ['Honda City', 'Honda Amaze', 'Toyota Innova', 'Toyota Fortuner', 'Toyota Glanza'],
  universal: ['Universal fit — verify size/model before ordering'],
};

interface PartType {
  name: string;
  hindi: string;
  category: string;
  brands: string[];
  groups: string[];
}

const TYPES: PartType[] = [
  // ── Engine ──
  { name: 'Timing Belt Kit', hindi: 'टाइमिंग बेल्ट किट', category: 'Engine', brands: ['Bosch', 'Gates', 'SKF'], groups: ['marutiHatch', 'hyundaiKia', 'tata'] },
  { name: 'Spark Plug Set', hindi: 'स्पार्क प्लग सेट', category: 'Engine', brands: ['NGK', 'Bosch', 'Denso'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'hondaToyota'] },
  { name: 'Ignition Coil', hindi: 'इग्निशन कॉइल', category: 'Engine', brands: ['Bosch', 'Denso', 'Valeo'], groups: ['marutiHatch', 'hyundaiKia', 'hondaToyota'] },
  { name: 'Engine Mount', hindi: 'इंजन माउंट', category: 'Engine', brands: ['SKF', 'Febi', 'CTR'], groups: ['marutiHatch', 'hyundaiKia', 'mahindra', 'hondaToyota'] },
  { name: 'Rocker Cover Gasket', hindi: 'रॉकर कवर गैस्केट', category: 'Engine', brands: ['SKF', 'Febi', 'Elring'], groups: ['marutiHatch', 'tata', 'hondaToyota'] },
  { name: 'Oil Pressure Switch', hindi: 'ऑयल प्रेशर स्विच', category: 'Engine', brands: ['Bosch', 'Denso', 'Valeo'], groups: ['marutiHatch', 'marutiSuv', 'tata'] },
  { name: 'Throttle Body Assembly', hindi: 'थ्रॉटल बॉडी', category: 'Engine', brands: ['Bosch', 'Denso', 'Valeo'], groups: ['hyundaiKia', 'tata', 'hondaToyota'] },
  { name: 'Crankshaft Position Sensor', hindi: 'क्रैंकशाफ्ट सेंसर', category: 'Engine', brands: ['Bosch', 'Denso', 'Valeo'], groups: ['marutiSuv', 'hyundaiKia', 'mahindra'] },
  { name: 'Camshaft Position Sensor', hindi: 'कैमशाफ्ट सेंसर', category: 'Engine', brands: ['Bosch', 'NGK', 'Denso'], groups: ['marutiHatch', 'tata', 'mahindra'] },
  { name: 'Piston Ring Set', hindi: 'पिस्टन रिंग सेट', category: 'Engine', brands: ['SKF', 'Mahle', 'Goetze'], groups: ['marutiHatch', 'mahindra', 'hondaToyota'] },
  // ── Brake ──
  { name: 'Brake Pad Set', hindi: 'ब्रेक पैड सेट', category: 'Brake', brands: ['Bosch', 'Brakes India', 'TVS'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Brake Disc Rotor', hindi: 'ब्रेक डिस्क रोटर', category: 'Brake', brands: ['Bosch', 'Brakes India', 'SKF'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'hondaToyota'] },
  { name: 'Brake Shoe Set', hindi: 'ब्रेक शू सेट', category: 'Brake', brands: ['TVS', 'Brakes India', 'Bosch'], groups: ['marutiHatch', 'tata', 'hyundaiKia'] },
  { name: 'Wheel Cylinder', hindi: 'व्हील सिलेंडर', category: 'Brake', brands: ['TVS', 'Brakes India', 'Febi'], groups: ['marutiHatch', 'marutiSuv', 'mahindra'] },
  { name: 'Brake Master Cylinder', hindi: 'ब्रेक मास्टर सिलेंडर', category: 'Brake', brands: ['Bosch', 'TVS', 'Valeo'], groups: ['marutiHatch', 'hyundaiKia', 'hondaToyota'] },
  { name: 'ABS Wheel Speed Sensor', hindi: 'ABS स्पीड सेंसर', category: 'Brake', brands: ['Bosch', 'Denso', 'SKF'], groups: ['hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Brake Booster', hindi: 'ब्रेक बूस्टर', category: 'Brake', brands: ['Bosch', 'Valeo', 'TVS'], groups: ['marutiSuv', 'hyundaiKia', 'hondaToyota'] },
  { name: 'Handbrake Cable', hindi: 'हैंडब्रेक केबल', category: 'Brake', brands: ['SKF', 'Febi', 'CTR'], groups: ['marutiHatch', 'tata', 'hyundaiKia'] },
  { name: 'Brake Hose Pipe', hindi: 'ब्रेक होज़ पाइप', category: 'Brake', brands: ['Febi', 'Brakes India', 'CTR'], groups: ['marutiHatch', 'mahindra', 'hondaToyota'] },
  { name: 'Brake Caliper Kit', hindi: 'ब्रेक कैलीपर किट', category: 'Brake', brands: ['Bosch', 'TVS', 'SKF'], groups: ['hyundaiKia', 'tata', 'mahindra'] },
  // ── Suspension ──
  { name: 'Shock Absorber', hindi: 'शॉक एब्जॉर्बर', category: 'Suspension', brands: ['Monroe', 'Gabriel', 'KYB'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Strut Assembly', hindi: 'स्ट्रट असेंबली', category: 'Suspension', brands: ['Monroe', 'Gabriel', 'SKF'], groups: ['marutiHatch', 'hyundaiKia', 'tata'] },
  { name: 'Coil Spring', hindi: 'कॉइल स्प्रिंग', category: 'Suspension', brands: ['SKF', 'CTR', 'Febi'], groups: ['marutiHatch', 'marutiSuv', 'mahindra'] },
  { name: 'Lower Arm Assembly', hindi: 'लोअर आर्म', category: 'Suspension', brands: ['CTR', 'SKF', 'Febi'], groups: ['hyundaiKia', 'tata', 'hondaToyota'] },
  { name: 'Ball Joint', hindi: 'बॉल जॉइंट', category: 'Suspension', brands: ['SKF', 'CTR', '555'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'mahindra'] },
  { name: 'Stabilizer Link Rod', hindi: 'स्टेबलाइज़र लिंक रॉड', category: 'Suspension', brands: ['CTR', 'SKF', 'Febi'], groups: ['marutiHatch', 'tata', 'hondaToyota'] },
  { name: 'Suspension Bush Kit', hindi: 'बुश किट', category: 'Suspension', brands: ['SKF', 'Febi', 'CTR'], groups: ['marutiHatch', 'mahindra', 'hyundaiKia'] },
  { name: 'Strut Mount Bearing', hindi: 'स्ट्रट माउंट बेयरिंग', category: 'Suspension', brands: ['SKF', 'KYB', 'CTR'], groups: ['marutiHatch', 'hyundaiKia', 'tata'] },
  { name: 'Sway Bar Bush', hindi: 'स्वे बार बुश', category: 'Suspension', brands: ['Febi', 'SKF', 'CTR'], groups: ['marutiSuv', 'mahindra', 'hondaToyota'] },
  { name: 'Leaf Spring', hindi: 'लीफ स्प्रिंग', category: 'Suspension', brands: ['SKF', 'Jamna Auto', 'CTR'], groups: ['mahindra', 'marutiSuv'] },
  // ── Steering ──
  { name: 'Steering Rack Assembly', hindi: 'स्टीयरिंग रैक', category: 'Steering', brands: ['SKF', 'Valeo', 'Rane'], groups: ['marutiHatch', 'hyundaiKia', 'tata'] },
  { name: 'Tie Rod End', hindi: 'टाई रॉड एंड', category: 'Steering', brands: ['CTR', 'SKF', '555'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'mahindra'] },
  { name: 'Rack End', hindi: 'रैक एंड', category: 'Steering', brands: ['CTR', 'SKF', 'Febi'], groups: ['hyundaiKia', 'tata', 'hondaToyota'] },
  { name: 'Power Steering Pump', hindi: 'पावर स्टीयरिंग पंप', category: 'Steering', brands: ['Valeo', 'SKF', 'Rane'], groups: ['marutiSuv', 'mahindra', 'hondaToyota'] },
  { name: 'Steering Spider Kit', hindi: 'स्टीयरिंग स्पाइडर किट', category: 'Steering', brands: ['SKF', 'CTR', 'Febi'], groups: ['marutiHatch', 'tata', 'hyundaiKia'] },
  { name: 'Steering Column Assembly', hindi: 'स्टीयरिंग कॉलम', category: 'Steering', brands: ['Valeo', 'Rane', 'SKF'], groups: ['marutiHatch', 'hyundaiKia', 'mahindra'] },
  { name: 'EPS Control Module', hindi: 'EPS मॉड्यूल', category: 'Steering', brands: ['Bosch', 'Denso', 'Valeo'], groups: ['hyundaiKia', 'tata', 'hondaToyota'] },
  // ── Electrical ──
  { name: 'Alternator', hindi: 'अल्टरनेटर', category: 'Electrical', brands: ['Bosch', 'Denso', 'Valeo'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Starter Motor', hindi: 'स्टार्टर मोटर', category: 'Electrical', brands: ['Bosch', 'Denso', 'Valeo'], groups: ['marutiHatch', 'hyundaiKia', 'mahindra', 'hondaToyota'] },
  { name: 'Horn Set', hindi: 'हॉर्न सेट', category: 'Electrical', brands: ['Bosch', 'Denso', 'Uno Minda'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'mahindra', 'universal'] },
  { name: 'Wiper Motor', hindi: 'वाइपर मोटर', category: 'Electrical', brands: ['Bosch', 'Valeo', 'Denso'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'hondaToyota'] },
  { name: 'Radiator Fan Motor', hindi: 'रेडिएटर फैन मोटर', category: 'Electrical', brands: ['Bosch', 'Valeo', 'Denso'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'mahindra'] },
  { name: 'Voltage Regulator', hindi: 'वोल्टेज रेगुलेटर', category: 'Electrical', brands: ['Bosch', 'Valeo', 'Denso'], groups: ['marutiSuv', 'mahindra', 'hondaToyota'] },
  { name: 'Fuse Box Assembly', hindi: 'फ्यूज़ बॉक्स', category: 'Electrical', brands: ['Uno Minda', 'Lumax', 'Valeo'], groups: ['marutiHatch', 'hyundaiKia', 'tata'] },
  { name: 'Relay Set', hindi: 'रिले सेट', category: 'Electrical', brands: ['Bosch', 'Uno Minda', 'Lumax'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'universal'] },
  // ── Filters ──
  { name: 'Oil Filter', hindi: 'ऑयल फिल्टर', category: 'Filters', brands: ['Bosch', 'Mann', 'SKF'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Air Filter', hindi: 'एयर फिल्टर', category: 'Filters', brands: ['Bosch', 'Mann', 'SKF'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Fuel Filter', hindi: 'फ्यूल फिल्टर', category: 'Filters', brands: ['Bosch', 'Mann', 'SKF'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'mahindra'] },
  { name: 'Cabin AC Filter', hindi: 'केबिन AC फिल्टर', category: 'Filters', brands: ['Bosch', 'Mann', 'SKF'], groups: ['hyundaiKia', 'tata', 'hondaToyota', 'marutiSuv'] },
  { name: 'Breather Filter', hindi: 'ब्रीदर फिल्टर', category: 'Filters', brands: ['SKF', 'Febi', 'Mann'], groups: ['marutiHatch', 'mahindra', 'universal'] },
  // ── Cooling ──
  { name: 'Radiator Assembly', hindi: 'रेडिएटर', category: 'Cooling', brands: ['Valeo', 'SKF', 'Denso'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata'] },
  { name: 'Water Pump', hindi: 'वॉटर पंप', category: 'Cooling', brands: ['SKF', 'Valeo', 'Febi'], groups: ['marutiHatch', 'hyundaiKia', 'mahindra', 'hondaToyota'] },
  { name: 'Thermostat', hindi: 'थर्मोस्टेट', category: 'Cooling', brands: ['SKF', 'Febi', 'Valeo'], groups: ['marutiHatch', 'tata', 'hyundaiKia', 'universal'] },
  { name: 'Radiator Hose', hindi: 'रेडिएटर होज़', category: 'Cooling', brands: ['Febi', 'SKF', 'CTR'], groups: ['marutiHatch', 'marutiSuv', 'mahindra'] },
  { name: 'Coolant Reservoir Tank', hindi: 'कूलेंट टंकी', category: 'Cooling', brands: ['SKF', 'Lumax', 'Valeo'], groups: ['hyundaiKia', 'tata', 'hondaToyota'] },
  { name: 'Intercooler', hindi: 'इंटरकूलर', category: 'Cooling', brands: ['Valeo', 'Denso', 'SKF'], groups: ['mahindra', 'hyundaiKia', 'tata'] },
  // ── Transmission ──
  { name: 'CV Joint Kit', hindi: 'CV जॉइंट किट', category: 'Transmission', brands: ['SKF', 'CTR', 'Febi'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'hondaToyota'] },
  { name: 'Drive Shaft Assembly', hindi: 'ड्राइव शाफ्ट', category: 'Transmission', brands: ['SKF', 'Valeo', 'CTR'], groups: ['marutiSuv', 'mahindra', 'hyundaiKia'] },
  { name: 'Gearbox Mount', hindi: 'गियरबॉक्स माउंट', category: 'Transmission', brands: ['SKF', 'Febi', 'CTR'], groups: ['marutiHatch', 'tata', 'hyundaiKia'] },
  { name: 'Gear Shift Cable', hindi: 'गियर शिफ्ट केबल', category: 'Transmission', brands: ['SKF', 'Febi', 'Valeo'], groups: ['marutiHatch', 'hyundaiKia', 'hondaToyota'] },
  { name: 'Transmission Speed Sensor', hindi: 'ट्रांसमिशन स्पीड सेंसर', category: 'Transmission', brands: ['Bosch', 'Denso', 'Valeo'], groups: ['hyundaiKia', 'tata', 'mahindra'] },
  { name: 'Half Shaft Bearing', hindi: 'हाफ शाफ्ट बेयरिंग', category: 'Transmission', brands: ['SKF', 'CTR', 'Febi'], groups: ['marutiSuv', 'mahindra', 'universal'] },
  // ── Clutch ──
  { name: 'Clutch Plate', hindi: 'क्लच प्लेट', category: 'Clutch', brands: ['Valeo', 'SKF', 'Luk'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Pressure Plate', hindi: 'प्रेशर प्लेट', category: 'Clutch', brands: ['Valeo', 'SKF', 'Luk'], groups: ['marutiHatch', 'hyundaiKia', 'mahindra'] },
  { name: 'Clutch Release Bearing', hindi: 'क्लच बेयरिंग', category: 'Clutch', brands: ['SKF', 'Valeo', 'Luk'], groups: ['marutiHatch', 'marutiSuv', 'tata'] },
  { name: 'Clutch Cable', hindi: 'क्लच केबल', category: 'Clutch', brands: ['SKF', 'Febi', 'CTR'], groups: ['marutiHatch', 'tata', 'hyundaiKia'] },
  { name: 'Clutch Master Cylinder', hindi: 'क्लच मास्टर सिलेंडर', category: 'Clutch', brands: ['TVS', 'Valeo', 'Brakes India'], groups: ['mahindra', 'hyundaiKia', 'hondaToyota'] },
  { name: 'Clutch Slave Cylinder', hindi: 'क्लच स्लेव सिलेंडर', category: 'Clutch', brands: ['TVS', 'Valeo', 'SKF'], groups: ['marutiSuv', 'mahindra', 'tata'] },
  // ── Exhaust ──
  { name: 'Silencer Muffler', hindi: 'साइलेंसर मफलर', category: 'Exhaust', brands: ['SKF', 'Febi', 'CTR'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'universal'] },
  { name: 'Catalytic Converter', hindi: 'कैटालिटिक कन्वर्टर', category: 'Exhaust', brands: ['Bosch', 'Denso', 'Valeo'], groups: ['hyundaiKia', 'tata', 'hondaToyota'] },
  { name: 'Exhaust Pipe Front', hindi: 'एग्ज़ॉस्ट पाइप', category: 'Exhaust', brands: ['SKF', 'Febi', 'CTR'], groups: ['marutiHatch', 'mahindra', 'tata'] },
  { name: 'Oxygen Sensor', hindi: 'ऑक्सीजन सेंसर', category: 'Exhaust', brands: ['Bosch', 'Denso', 'NGK'], groups: ['marutiHatch', 'hyundaiKia', 'hondaToyota'] },
  { name: 'Exhaust Gasket Set', hindi: 'एग्ज़ॉस्ट गैस्केट सेट', category: 'Exhaust', brands: ['Elring', 'Febi', 'SKF'], groups: ['marutiHatch', 'mahindra', 'universal'] },
  // ── Body ──
  { name: 'Front Bumper', hindi: 'फ्रंट बम्पर', category: 'Body', brands: ['Lumax', 'SKF', 'Uno Minda'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'mahindra'] },
  { name: 'Rear Bumper', hindi: 'रियर बम्पर', category: 'Body', brands: ['Lumax', 'SKF', 'Uno Minda'], groups: ['marutiHatch', 'hyundaiKia', 'hondaToyota'] },
  { name: 'Outer Door Handle', hindi: 'डोर हैंडल', category: 'Body', brands: ['Uno Minda', 'Lumax', 'SKF'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'universal'] },
  { name: 'ORVM Side Mirror', hindi: 'साइड मिरर शीशा', category: 'Body', brands: ['Uno Minda', 'Lumax', 'SKF'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'mahindra'] },
  { name: 'Bonnet Strut Set', hindi: 'बोनट स्ट्रट', category: 'Body', brands: ['SKF', 'Febi', 'CTR'], groups: ['hyundaiKia', 'tata', 'hondaToyota', 'universal'] },
  { name: 'Fender Liner', hindi: 'फेंडर लाइनर', category: 'Body', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['marutiSuv', 'mahindra', 'hyundaiKia'] },
  { name: 'Mud Flap Set', hindi: 'मड फ्लैप सेट', category: 'Body', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['marutiHatch', 'tata', 'universal'] },
  { name: 'Side Beading Set', hindi: 'साइड बीडिंग सेट', category: 'Body', brands: ['Uno Minda', 'Lumax', 'SKF'], groups: ['marutiHatch', 'hyundaiKia', 'hondaToyota'] },
  // ── Lighting ──
  { name: 'Headlight Assembly', hindi: 'हेडलाइट', category: 'Lighting', brands: ['Lumax', 'Uno Minda', 'Philips'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Tail Light Assembly', hindi: 'टेल लाइट', category: 'Lighting', brands: ['Lumax', 'Uno Minda', 'Philips'], groups: ['marutiHatch', 'hyundaiKia', 'tata'] },
  { name: 'Fog Lamp Set', hindi: 'फॉग लैंप सेट', category: 'Lighting', brands: ['Philips', 'Osram', 'Lumax'], groups: ['marutiSuv', 'hyundaiKia', 'mahindra', 'hondaToyota'] },
  { name: 'Indicator Lamp', hindi: 'इंडिकेटर लैंप', category: 'Lighting', brands: ['Philips', 'Osram', 'Uno Minda'], groups: ['marutiHatch', 'tata', 'universal'] },
  { name: 'Halogen Bulb Set', hindi: 'बल्ब सेट', category: 'Lighting', brands: ['Philips', 'Osram', 'Bosch'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'universal'] },
  { name: 'Number Plate Light', hindi: 'नंबर प्लेट लाइट', category: 'Lighting', brands: ['Philips', 'Osram', 'Lumax'], groups: ['marutiHatch', 'mahindra', 'universal'] },
  // ── Tyres & Wheels ──
  { name: 'Tyre', hindi: 'टायर', category: 'Tyres & Wheels', brands: ['MRF', 'Bridgestone', 'Apollo', 'CEAT'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Alloy Wheel Rim', hindi: 'अलॉय व्हील रिम', category: 'Tyres & Wheels', brands: ['SKF', 'Neo', 'Lumax'], groups: ['hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Wheel Hub Bearing', hindi: 'व्हील हब बेयरिंग', category: 'Tyres & Wheels', brands: ['SKF', 'CTR', 'Febi'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'mahindra'] },
  { name: 'Wheel Nut Set', hindi: 'व्हील नट सेट', category: 'Tyres & Wheels', brands: ['CTR', 'Febi', 'SKF'], groups: ['marutiHatch', 'tata', 'universal'] },
  { name: 'Tyre Valve Stem', hindi: 'टायर वाल्व स्टेम', category: 'Tyres & Wheels', brands: ['SKF', 'Febi', 'CTR'], groups: ['universal', 'marutiHatch', 'hyundaiKia'] },
  { name: 'Wheel Cap Set', hindi: 'व्हील कैप सेट', category: 'Tyres & Wheels', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'universal'] },
  // ── Battery ──
  { name: 'Car Battery', hindi: 'कार बैटरी', category: 'Battery', brands: ['Exide', 'Amaron', 'Tata Green'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Battery Terminal Set', hindi: 'बैटरी टर्मिनल सेट', category: 'Battery', brands: ['Exide', 'Amaron', 'SKF'], groups: ['marutiHatch', 'hyundaiKia', 'universal'] },
  { name: 'Battery Cable Set', hindi: 'बैटरी केबल सेट', category: 'Battery', brands: ['SKF', 'Febi', 'CTR'], groups: ['marutiSuv', 'mahindra', 'universal'] },
  { name: 'Jumper Cable', hindi: 'जम्पर केबल', category: 'Battery', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['universal', 'marutiHatch'] },
  { name: 'Battery Tray', hindi: 'बैटरी ट्रे', category: 'Battery', brands: ['Exide', 'SKF', 'Lumax'], groups: ['marutiHatch', 'tata', 'hyundaiKia'] },
  // ── AC ──
  { name: 'AC Compressor', hindi: 'AC कंप्रेसर', category: 'AC', brands: ['Valeo', 'Denso', 'Sandhen'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'hondaToyota'] },
  { name: 'AC Condenser', hindi: 'AC कंडेनसर', category: 'AC', brands: ['Valeo', 'Denso', 'SKF'], groups: ['hyundaiKia', 'tata', 'hondaToyota'] },
  { name: 'AC Blower Motor', hindi: 'AC ब्लोअर मोटर', category: 'AC', brands: ['Valeo', 'Denso', 'Uno Minda'], groups: ['marutiHatch', 'hyundaiKia', 'mahindra'] },
  { name: 'AC Expansion Valve', hindi: 'AC एक्सपेंशन वाल्व', category: 'AC', brands: ['Valeo', 'Denso', 'SKF'], groups: ['marutiSuv', 'hondaToyota', 'universal'] },
  { name: 'AC Belt', hindi: 'AC बेल्ट', category: 'AC', brands: ['SKF', 'Gates', 'Febi'], groups: ['marutiHatch', 'tata', 'hyundaiKia'] },
  { name: 'AC Receiver Drier', hindi: 'AC रिसीवर ड्रायर', category: 'AC', brands: ['Valeo', 'Denso', 'SKF'], groups: ['hyundaiKia', 'mahindra', 'hondaToyota'] },
  // ── Interior ──
  { name: 'Seat Cover Set', hindi: 'सीट कवर सेट', category: 'Interior', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'universal'] },
  { name: 'Floor Mat Set', hindi: 'फ्लोर मैट सेट', category: 'Interior', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'universal'] },
  { name: 'Steering Wheel Cover', hindi: 'स्टीयरिंग कवर', category: 'Interior', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['universal', 'marutiHatch'] },
  { name: 'Gear Knob', hindi: 'गियर नॉब', category: 'Interior', brands: ['SKF', 'Uno Minda', 'Lumax'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'universal'] },
  { name: 'Dashboard Mat', hindi: 'डैशबोर्ड मैट', category: 'Interior', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['marutiSuv', 'mahindra', 'hondaToyota'] },
  { name: 'Sun Shade Set', hindi: 'सन शेड सेट', category: 'Interior', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['universal', 'hyundaiKia'] },
  // ── Accessories ──
  { name: 'Wiper Blade Set', hindi: 'वाइपर ब्लेड सेट', category: 'Accessories', brands: ['Bosch', 'Valeo', 'SKF'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Car Body Cover', hindi: 'कार कवर', category: 'Accessories', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['universal', 'marutiHatch', 'hyundaiKia'] },
  { name: 'Mobile Phone Holder', hindi: 'मोबाइल होल्डर', category: 'Accessories', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['universal'] },
  { name: 'Dash Camera', hindi: 'डैश कैमरा', category: 'Accessories', brands: ['Bosch', 'SKF', 'Uno Minda'], groups: ['universal', 'hyundaiKia', 'mahindra'] },
  { name: 'Seat Belt Assembly', hindi: 'सीट बेल्ट', category: 'Accessories', brands: ['SKF', 'Valeo', 'Uno Minda'], groups: ['marutiHatch', 'tata', 'hyundaiKia'] },
  { name: 'First Aid Kit', hindi: 'फर्स्ट एड किट', category: 'Accessories', brands: ['SKF', 'Lumax', 'Uno Minda'], groups: ['universal'] },
  // ── Oils & Fluids ──
  { name: 'Engine Oil', hindi: 'इंजन ऑयल', category: 'Oils & Fluids', brands: ['Castrol', 'Shell', 'Mobil', 'Servo'], groups: ['marutiHatch', 'marutiSuv', 'hyundaiKia', 'tata', 'mahindra', 'hondaToyota'] },
  { name: 'Coolant Fluid', hindi: 'कूलेंट', category: 'Oils & Fluids', brands: ['Castrol', 'Shell', 'SKF'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'universal'] },
  { name: 'Brake Fluid', hindi: 'ब्रेक ऑयल', category: 'Oils & Fluids', brands: ['Bosch', 'Castrol', 'SKF'], groups: ['marutiHatch', 'hyundaiKia', 'tata', 'universal'] },
  { name: 'Gear Oil', hindi: 'गियर ऑयल', category: 'Oils & Fluids', brands: ['Castrol', 'Shell', 'Mobil'], groups: ['marutiSuv', 'mahindra', 'tata'] },
  { name: 'Power Steering Fluid', hindi: 'स्टीयरिंग ऑयल', category: 'Oils & Fluids', brands: ['Castrol', 'SKF', 'Febi'], groups: ['marutiHatch', 'mahindra', 'hyundaiKia'] },
  { name: 'Windshield Washer Fluid', hindi: 'वॉशर फ्लूइड', category: 'Oils & Fluids', brands: ['SKF', 'Castrol', 'Lumax'], groups: ['universal', 'marutiHatch'] },
  { name: 'Multi-purpose Grease', hindi: 'ग्रीस', category: 'Oils & Fluids', brands: ['SKF', 'Castrol', 'Servo'], groups: ['universal', 'mahindra'] },
];

function hashKey(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

let cache: SeedCatalogRow[] | null = null;

export function buildSeedCatalog(): SeedCatalogRow[] {
  if (cache) return cache;
  const rows: SeedCatalogRow[] = [];
  const seen = new Set<string>();
  for (const t of TYPES) {
    const name = `${t.name} · ${t.hindi}`;
    for (const brand of t.brands) {
      for (const g of t.groups) {
        const fitment = (GROUPS[g] || []).join(', ');
        const key = `${t.category}|${name}|${brand}|${fitment}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({
          id: `seed-${hashKey(key)}`,
          name,
          brand,
          category: t.category,
          fitment,
          description: `Reference seed entry — verify exact fitment/OEM with your supplier before ordering. हिंदी: ${t.hindi}`,
        });
      }
    }
  }
  cache = rows;
  return rows;
}

export const SEED_CATALOG_FLAG = 'seed_catalog_installed_v1';
