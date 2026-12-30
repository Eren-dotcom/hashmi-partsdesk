// Design lock — Option C "Minimal Premium" board.
// White background, black type, lime #C8F542 accent, calm greys, 1px
// dividers, 16px radius, list rows over heavy cards. Inter everywhere.
// `purple` is retained as a legacy token name for older call-sites but is
// remapped to ink black so no electric-purple surfaces remain.

export const COLORS = {
  lime: '#C8F542',
  black: '#111111',
  white: '#FFFFFF',
  purple: '#111111',
  purpleDark: '#000000',
  bg: '#FFFFFF',
  surface: '#F5F5F3',
  red: '#D92D20',
  muted: '#6F6F6F',
  borderSoft: '#E7E7E2',
  limeSoft: '#F1F9DF',
  // Loading/splash screen (white Minimal Premium frame around the approved logo).
  splashBg: '#FFFFFF',
  splashTrack: '#E7E7E2',
  splashMuted: '#6F6F6F',
};

export const RADIUS = { card: 16, button: 16, chip: 999, tile: 16, input: 16 } as const;

export const APP_TAGLINE = 'Stock • Scan • Sell • Sorted';
export const APP_NAME = 'Hashmi';
export const APP_SUBTITLE = 'Mechanical & Car Spare Parts';
export const APP_VERSION = '1.3.1';
export const PACKAGE_ID = 'com.hashmi.inventory';
export const LOCAL_SHOP_ID = 'local-shop';

// Default category engine. Custom categories are added by the owner in-app
// (stored in settings) and merged with this list. No seeded business data.
export const DEFAULT_CATEGORIES: string[] = [
  'Engine',
  'Brake',
  'Suspension',
  'Steering',
  'Electrical',
  'Filters',
  'Cooling',
  'Transmission',
  'Clutch',
  'Exhaust',
  'Body',
  'Lighting',
  'Tyres & Wheels',
  'Battery',
  'AC',
  'Interior',
  'Accessories',
  'Oils & Fluids',
];

// Default brand suggestions for pickers. Tile counts are always computed live
// from the item table — an empty shop shows 0 on every brand tile.
export const DEFAULT_BRANDS: string[] = [
  'Maruti Suzuki',
  'Hyundai',
  'Tata Motors',
  'Mahindra',
  'Bosch',
  'NGK',
  'Toyota',
  'Honda',
  'Kia',
  'Volkswagen',
  'Skoda',
  'Renault',
  'Nissan',
  'Lucas',
  'Gabriel',
  'Exide',
  'Amaron',
  'Castrol',
  'Kirloskar',
  'UNO Minda',
];

// Common Indian car models offered as one-tap fitment chips in Add Part.
export const POPULAR_CARS: string[] = [
  'Swift',
  'Baleno',
  'Wagon R',
  'Alto',
  'Dzire',
  'Brezza',
  'i20',
  'Creta',
  'Venue',
  'Santro',
  'Nexon',
  'Punch',
  'Harrier',
  'Safari',
  'Scorpio',
  'Bolero',
  'Thar',
  'Innova',
  'Fortuner',
  'Civic',
  'City',
  'Seltos',
  'Sonet',
  'Taigun',
  'Virtus',
  'Kwid',
  'Triber',
  'Magnite',
];

export const CUSTOMER_TYPES: string[] = ['Retail', 'Garage', 'Trade', 'Fleet'];

export const RETURN_TYPES: string[] = ['Sales Return', 'Warranty Claim', 'Exchange', 'Damaged'];

export const PAYMENT_MODES: string[] = ['UPI', 'Cash', 'Card', 'Credit'];

// Brand tile accent colours (text-only brand labels).
export const BRAND_ACCENTS: Record<string, string> = {
  'Maruti Suzuki': '#0B3D91',
  Hyundai: '#002C5F',
  'Tata Motors': '#1B4F9C',
  Mahindra: '#C8102E',
  Bosch: '#C8102E',
  NGK: '#E31837',
  Toyota: '#EB0A1E',
  Honda: '#CC0000',
  Kia: '#05141F',
  Volkswagen: '#001E50',
  Skoda: '#0E3B2E',
  Renault: '#FFCC33',
  Nissan: '#C3002F',
};
