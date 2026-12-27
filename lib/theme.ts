export const colors = {
  bg: '#0D1015',
  bgElevated: '#12161C',
  card: '#161B22',
  cardBorder: '#222A35',
  glass: 'rgba(22, 27, 34, 0.85)',
  amber: '#F5A623',
  amberDark: '#E67E00',
  orange: '#FF6B00',
  orangeDeep: '#FF4500',
  green: '#22C55E',
  greenDark: '#16A34A',
  red: '#EF4444',
  redDark: '#DC2626',
  blue: '#3B82F6',
  blueCard: '#1A3A5C',
  blueCardBorder: '#2A5A8C',
  cream: '#F7F1E5',
  creamText: '#2C2416',
  creamMuted: '#6B5E4A',
  text: '#FFFFFF',
  textSecondary: '#9AA3B2',
  textMuted: '#6B7280',
  chip: '#1C222C',
  chipActive: '#2A2110',
  chipBorder: '#2E3642',
  input: '#0F1319',
  inputBorder: '#2A3340',
  success: '#22C55E',
  warning: '#F59E0B',
  danger: '#EF4444',
  overlay: 'rgba(0,0,0,0.65)',
  white: '#FFFFFF',
  black: '#000000',
};

export const gradients = {
  hero: ['#F5A623', '#FF6B00'] as const,
  heroSoft: ['#FFB84D', '#FF6B00'] as const,
  green: ['#22C55E', '#16A34A'] as const,
  red: ['#EF4444', '#DC2626'] as const,
  blue: ['#3B82F6', '#1D4ED8'] as const,
  card: ['#1A1F28', '#12161C'] as const,
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
};

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  full: 999,
};

export const shadows = {
  card: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 12,
    elevation: 6,
  },
  fab: {
    shadowColor: '#FF6B00',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.45,
    shadowRadius: 14,
    elevation: 10,
  },
};
