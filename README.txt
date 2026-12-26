STEALTH FACTORY PWA update

Added:
- Inventory product photo upload (iPhone photo library/camera picker)
- Product photo thumbnails in inventory
- Sales entry: product, quantity, unit price, channel (store/event/DM), notes
- Stock quantity decrement after sale entry

Before using image upload:
1. Open Supabase SQL Editor.
2. Run SETUP_STORAGE.sql.
3. Upload all files in this folder to the root of the existing GitHub repository, replacing same-name files.

Important:
- This is an early operational build, not a production-audited accounting system.
- Sales header and item/stock updates are separate requests; if the network fails mid-operation, check the records before retrying to avoid duplicates.
- Review and tighten Supabase RLS before inviting staff or storing sensitive customer data.
