# Hashmi — Car Spare Parts Inventory

Offline-first React Native (Expo) inventory app for Indian auto spare shops.

- **Package:** `com.hashmi.inventory`
- **Version:** `1.0.0`
- **Theme:** Premium dark `#0D1015` + amber/orange gradients

## Features

Dashboard, inventory CRUD, QR/barcode scan (IN/OUT/bulk), GST invoices, customer khata, suppliers & POs, multi-location transfer, batch labels, earnings (owner), PIN roles, Hindi/English, backup JSON/CSV, fitment search, returns/warranty, low-stock reorder.

## Run

```bash
npm install
npx expo start
```

## Android APK

```bash
npx eas build -p android --profile preview
```

Requires EAS account. `eas.json` is included with APK profile.

## Permissions

CAMERA, INTERNET (and storage for media). Declared in `app.json`.

## Data

Starts **empty** (0 items, ₹0). Only default categories + Shop/Godown locations are seeded. All business data is user-created and stored in on-device SQLite.
