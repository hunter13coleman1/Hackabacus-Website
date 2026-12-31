# Moving off Lemon Squeezy

Lemon Squeezy stops processing payments on **March 31, 2027**
([announcement](https://docs.lemonsqueezy.com/migration)). It handled checkout and license keys.

| Job | Replacement |
|---|---|
| License keys | Our own server: `api/licenses/*` on hackabacus.com, stored in Postgres |
| Checkout, sales tax, billing | Stripe Managed Payments: `api/checkout`, `api/webhooks/stripe` |
| Emailing keys | Resend, plus the `/welcome` page after checkout |
| License dashboard | `npm run licenses` |

**Add-in versions up to 1.4.8 only talk to Lemon Squeezy.** They stop working within about 10 days of
its license API going away, perpetual licenses included. Every customer must install the new version first.

## Step 1: License server (do now)

No terminal needed. A daily job creates the tables and copies every license, activated computer and
paid-through date from Lemon Squeezy. It stops by itself at the shutdown.

1. In Vercel, open the project whose **Settings > Domains** lists `www.hackabacus.com`. Two projects deploy
   this repo (`hackabacus-website` and `hackabacus-website-gh4q`); only the live one needs this.
2. **Storage > Create Database > Neon (Postgres)**. Connect it to that project for Production, with no
   variable prefix. This adds `DATABASE_URL`.
3. In Lemon Squeezy, create an API key under **Settings > API** (live mode).
4. In Vercel, under **Settings > Environment Variables**, add for Production:
   - `LEMONSQUEEZY_API_KEY`: the key from step 3
   - `CRON_SECRET`: 32 or more random letters and numbers, from a password generator
5. Merge the license server pull request. If it was already merged, redeploy so the variables take effect.
6. **Settings > Cron Jobs**: run `/api/cron/import-lemonsqueezy` once. Its log shows totals per plan and how many
   computers each license allows. The license count should match Lemon Squeezy. If a variable is missing,
   the log names it.
7. Run `LicenseChecks.exe https://www.hackabacus.com/api/licenses <a test key>` from the app repo.

Existing customers keep the computer limit they have in Lemon Squeezy. New sales use `activations` in
`api/_lib/plans.js`, which matches the pricing page: 1 for monthly, 2 for annual and one-time.

## Step 2: Release the add-in (right after step 1 passes)

1. Merge the add-in pull request, raise the version and push the release tag as usual.
2. Email every customer their key and a link to update. Older versions only show updates on the ribbon's license
   button. The job `/api/cron/email-update` does this, once per customer:
   - It needs `RESEND_API_KEY` and hackabacus.com verified in Resend. Release the add-in first.
   - In Vercel, set `UPDATE_EMAIL=test`, redeploy, and run the job under **Settings > Cron Jobs**. A sample goes to
     hunter@hackabacus.com.
   - Set `UPDATE_EMAIL=send`, redeploy, and run it again. When its log shows `customers_waiting: 0`, remove
     `UPDATE_EMAIL` and redeploy, or new Lemon Squeezy buyers will get the email too.

Until March 31 the server checks imported keys with Lemon Squeezy, so old and new versions work side by side.

## Step 3: Stripe checkout (start by mid-January)

1. Set up Stripe Managed Payments from <https://app.lemonsqueezy.com/migration>. When asked for an account, create a
   new one. It copies the products and discounts into a sandbox, but not customers or subscriptions.
2. In that **sandbox**, run `STRIPE_SECRET_KEY=sk_test_... npm run stripe:setup`. It links the copied products to the
   website and creates the student coupon. `CHECK BY HAND` means a copied price does not match `api/_lib/plans.js`.
   When you go live, copy the products into the live account first, then run it with the live key.
3. Add a webhook to `https://www.hackabacus.com/api/webhooks/stripe` with these events:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `charge.refunded`.
4. Verify hackabacus.com as a sender in Resend.
5. Set the variables below for Vercel's **Preview** environment and buy each plan with a test card. Confirm the
   trial, the discount code box and seat counts: Stripe's docs do not say how these behave with Managed Payments.
   Also test a student code: request one on `/students` with a .edu address you can open, then buy each Individual
   plan with it. Check that the total is half price, the second use is refused, and it does not work on Team plans.
6. Repeat with live keys in **Production**, set `CHECKOUT_PROVIDER=stripe` and redeploy. The pricing buttons
   switch over. Remove the variable and redeploy to switch back.
7. Check the discount codes Lemon Squeezy copied to Stripe: they keep their old limits. Student codes are automatic, see below.

## Step 4: Move existing subscriptions

Importing licenses does not move billing. Until this step, Lemon Squeezy still charges existing customers, and
renewals stop on March 31, 2027 for anyone not moved
([guide](https://docs.lemonsqueezy.com/migration/guide/subscriptions)).

- Card subscriptions keep their price, billing dates, trial and discounts, with no new card entry. Cards issued in
  India must be reauthorized.
- PayPal subscriptions cannot move. Those customers must buy again, so contact them yourself.
- Finish and test step 3 first. Third-party guides say starting this blocks new Lemon Squeezy orders for good.

1. **First**, in Lemon Squeezy add a webhook for `subscription_migrated` to
   `https://www.hackabacus.com/api/webhooks/lemonsqueezy` and save its secret in Vercel.
2. Start the migration in the Stripe toolkit. Customers get 14 days' notice.
3. For each one, `npm run licenses -- find <email>` should show source `stripe`. If not, use
   `npm run licenses -- link <key> <sub_...>`.

## Step 5: Last week of March

1. In Vercel, check that the daily import succeeded on March 30, or run it by hand. This is the last chance to
   copy keys and activated computers.
2. Export orders, customers and tax documents from Lemon Squeezy.
3. Subscriptions that never moved stay licensed until 14 days after their next renewal date.
   Use `npm run licenses -- extend <key> <date>` for anyone who should keep access.

## Customer locations

Each license stores the customer's billing city, region and country. The daily import fills them in from Lemon Squeezy,
existing customers included, and Stripe purchases save them at checkout. Often only the country is known. To list
them, open the database in Vercel (**Storage**), then run this in Neon's SQL editor:

```
select customer_name, customer_email, customer_city, customer_region, customer_country
  from licenses order by created_at desc;
```

## Lost license keys

`/resend-key` emails a customer their keys, only to the address on the license, at most once an hour. The form
appears when `RESEND_API_KEY` is set (it does not need Stripe); before that the page tells customers to email support.

## Student codes

`/students` emails a one-use, 50% off code to any .edu address (`api/students`, `api/_lib/students.js`). The form
appears when `CHECKOUT_PROVIDER=stripe`; before that the page tells students to email support.

- `npm run stripe:setup` creates the `student-50` coupon. It works on Individual plans only and lasts as long as the
  subscription runs. Stripe coupons can't be edited, so to change that, give `STUDENT_COUPON` a new ID in
  `api/_lib/plans.js` and run the setup again.
- The daily job in step 1 creates the `student_codes` table.
- Students without a .edu address: create a promotion code on `student-50` in the Stripe Dashboard, limited to one use.

## Vercel environment variables

| Name | Needed for |
|---|---|
| `DATABASE_URL` | Everything (added by Neon) |
| `LEMONSQUEEZY_API_KEY`, `CRON_SECRET` | Step 1. Remove both after the shutdown |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Step 3 |
| `RESEND_API_KEY` | Step 3 |
| `LICENSE_EMAIL_FROM` | Optional, default `Hackabacus <licenses@hackabacus.com>` |
| `UPDATE_EMAIL` | Step 2: `test` or `send`. Remove when done |
| `CHECKOUT_PROVIDER` | Set to `stripe` to switch the buttons |
| `LEMONSQUEEZY_WEBHOOK_SECRET` | Step 4 |
| `LEMONSQUEEZY_CUTOFF` | Optional, default `2027-03-31T00:00:00Z` |

## Running commands by hand

`npm run licenses`, `stripe:setup` and `ls:import` run on a computer with the project's variables:

```
npm install
npx vercel link
npx vercel env pull .env.local
node --env-file=.env.local scripts/licenses.mjs find name@example.com
```

`.env.local` holds secrets; git ignores it.

## Tests

`TEST_DATABASE_URL=postgres://... npm test` against an empty scratch database. The tests erase its license tables.
