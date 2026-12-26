STEALTH FACTORY PWA starter
Upload these 5 files to the ROOT of your GitHub Pages repository. Enable Settings > Pages > Deploy from a branch > main > /(root). Open the resulting HTTPS site in Safari.
Enter Supabase Project URL and the sb_publishable_ key only. Never use a secret/service_role key.
This is an initial app shell: dashboard, inventory list/add, customer list/add, sales list. RLS policies must permit the signed-in role to perform the intended operations. Test with non-sensitive data first.