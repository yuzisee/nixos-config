import fs from 'fs';
import { test, expect, errors, type Page, type Locator, type Response } from '@playwright/test';

const LAUNCH_MODE: string = 'prod';
// const LAUNCH_MODE: string = 'dev';

// https://www.lifetimeactivities.com/sunnyvale/court-reservations-policies/
// "Verified Sunnyvale residents may reserve courts 8 days in advance. Unverified Residents and Non-Residents may reserve courts 7 days in advance"
const LOOK_N_DAYS_IN_FUTURE: number = 8;
// e.g. queue up on Sunday evening, to run Monday at noon, to try and book the *next* Tuesday slot 8 days after that

const EARLIEST_HOUR_TO_BOOK: number = 7; // for runtime efficiency, don't even parse times earlier than this
// [!TIP]
// If it can't grab any of the `FAVOURITE_TIMES_BEST_FIRST[overrideAmPm]` times, it will book the earliest timeslot starting from `EARLIEST_HOUR_TO_BOOK`
const FAVOURITE_TIMES_BEST_FIRST: Record<'AM' | 'PM', string[]> = {
  AM: ['9:00 AM', '9:30 AM'],
  PM: ['8:30 PM', '9:00 PM', '8:00 PM']
};
// [!NOTE]
// Only ONE of the FAVOURITE_TIMES_BEST_FIRST lists will be considered, based on the value of `preset_ampm` in https://github.com/yuzisee/nixos-config/blob/8b133175f158cecd1a55d5cc74fe878ffc7d45bd/.github/workflows/bookit.yml#L40-L49

const DURATION_STR: string = '1 hour';

const HOME_URL: string = 'https://mobileapp.courtreserve.com/Online/Reservations/Bookings/13233?sId=16984';
// const HOME_URL: string = 'https://app.courtreserve.com/Online/Portal/Index/13233';
//// const HOME_URL: string = 'https://app.courtreserve.com/Online/Reservations/Bookings/13233?sId=16984';
//// const HOME_URL: string = 'https://app.courtreserve.com/Online/MyProfile/MyClubs/13233';
// const HOME_CLUB: string = 'Lifetime Activities: Sunnyvale';
const HOME_TIMEZONE: string = 'America/Los_Angeles';

const GENERIC_SPINNER: string = 'div.ant-spin > span.ant-spin-dot-holder > span.ant-spin-dot';

// Playwright documentation complains that if you call `isVisible()` directly that the results will be flaky...
// So, we'll need this helper function to check if a certain element becomes visible after the page finishes loading (Playwright auto-wait)
async function locator_visible(pw_locator: Locator, timeout_ms: number): Promise<boolean> {
  if ((timeout_ms === undefined) || (timeout_ms == null)) {
    throw new Error('Please call locator_visible with timeout_ms set to some value');
  }

  try {
    await pw_locator.waitFor({state: 'visible', timeout: timeout_ms});
    return true;
  } catch (e) {
    if (e instanceof errors.TimeoutError) {
      return false;
    } else {
      throw e;
    }
  }
}

interface SerializedDate {
  local_isoString: string;
  local_shortTime: string;
  local_generalString: string;
  local_hour: number;
  local_minute: number;
  local_second: number;
  local_valueOf: number; // if you need the milliseconds, or something like that
}
// By setting `timezoneId` and implementing a `localtime_datenow` helper function, we have an easy way to do math inside a specific time zone
// (The booking site shows times in the local time zone of the court you're trying to book, so try to match that here)
test.use({
  // https://playwright.dev/docs/emulation
  // https://playwright.dev/docs/api/class-testoptions#test-options-timezone-id
  timezoneId: HOME_TIMEZONE,
});

async function localtime_datenow(p: Page, undefined_means_now: number | undefined): Promise<SerializedDate> {
  const date_in_playwright: SerializedDate = await p.evaluate(
    function(captured_millis) {
      function tzoffset_str(dt : Date) : string {
         var tzoffset : number = dt.getTimezoneOffset(); // FYI: `getTimezoneOffset` is not the offset of the DATE value itself, but rather the offset of the browser AT THE TIME the date value represents
         if (tzoffset == 0) {
           return 'Z';
         } else {
           var tzoffset_hour : number = Math.floor(Math.abs(tzoffset) / 60.0);
           var tzoffset_minute : number = (Math.abs(tzoffset) % 60);
           // [!TIP]
           // When you get tzoffset 480 that's actually UTC-8:00 (it's the negative direction)
           var tzoffset_direction : string = ((tzoffset <= 0) ? '+' : '-');
           // ^^^ Technically London is "+00:00" according to https://en.wikipedia.org/wiki/ISO_8601#Time_offsets_from_UTC

           return tzoffset_direction + tzoffset_hour.toString().padStart(2, '0') + ':' + tzoffset_minute.toString().padStart(2, '0');
         }
      }
      var localtime_date : Date = (captured_millis === undefined) ? (new Date()) : (new Date(captured_millis));

      var localtime_monthnum : string = (localtime_date.getMonth() + 1).toString().padStart(2, '0');
      var localtime_isodate : string = localtime_date.getFullYear() + '-' + localtime_monthnum + '-' + localtime_date.getDate().toString().padStart(2, '0');
      var localtime_isotime : string = localtime_date.getHours().toString().padStart(2, '0') + ':' +
                                       localtime_date.getMinutes().toString().padStart(2, '0') + ':' +
                                       localtime_date.getSeconds().toString().padStart(2, '0');

      var localtime_ampm_hr: number = (localtime_date.getHours() == 0) ? 12 : ((localtime_date.getHours() < 13) ? localtime_date.getHours() : (localtime_date.getHours() - 12));
      var localtime_shortstr : string = '' + localtime_ampm_hr + ':' + localtime_date.getMinutes().toString().padStart(2, '0');

      var localdate_serialized = {
        local_valueOf: localtime_date.valueOf(),
        local_shortTime: localtime_shortstr + ' ' + (localtime_date.getHours() >= 12 ? 'PM' : 'AM'),
        local_isoString: localtime_isodate + 'T' + localtime_isotime + tzoffset_str(localtime_date), // ugh, they give us toISOString() but that converts to UTC anyway?
        local_generalString: localtime_date.toString(),
        local_hour: localtime_date.getHours(),
        local_minute: localtime_date.getMinutes(),
        local_second: localtime_date.getSeconds(),
      };

      return localdate_serialized;
    }, undefined_means_now
  );

  return date_in_playwright;
}
async function localtime_slotstart(p: Page, b: BookingSlotPayload): Promise<SerializedDate> {
  const millis_str: string = b.Start.replace(/\D/g, "");
  const millis_int: number = Number.parseInt(millis_str, 10);

  return localtime_datenow(p, millis_int);
}

// Return: `true` if we are close enough to noon that you should probably proceed, `false` if we did sleep some, but in order to be safe against daylight savings time changes we want you to sleep again
async function sleep_until_noon(p: Page): Promise<boolean> {
  const countdown: SerializedDate = await localtime_datenow(p, undefined);
  if ((countdown.local_hour > 12) || (countdown.local_hour < 10)) {
    // 10am or earlier?
    // 1pm or later?
    console.log('countdown.local_hour is ' + countdown.local_hour + ' so sleep one hour and check again.');
    await p.waitForTimeout(60 * 60 * 1000.0);

    return false;
  } else if (countdown.local_hour == 10) {
    console.log('countdown["local_hour"] is ' + countdown.local_hour + ', which is almost 11am so sleep ~30mins and check again.');
    await p.waitForTimeout(29 * 60 * 1000.0);

    return false;
  } else {
    // It's almost noon!
    // The day is not selectable until exactly noon, so we'll need to wait just a bit more...

    if (countdown.local_hour == 11) {
      if ((countdown.local_minute < 59) || (countdown.local_second < 53)) {

        const secondsUntilNoon: number =
//          (11 - countdown.local_hour) * 60 * 60 +
          (60 - countdown.local_minute - 1) * 60 +  // e.g. if it's 11:59:30, you want to wait 0 minutes and 30 seconds
          (60 - countdown.local_second);

	console.log('Almost at time, sleep the final ' + (secondsUntilNoon / 60.0) + ' minutes until just a few seconds before noon');
        await p.waitForTimeout((secondsUntilNoon - 4.0) * 1000.0); // wait until 4 seconds left...
      } else {
        // It's 11:59:53pm~noon, so just return true and get going! Don't sleep, it's time to act!
      }
    } else {
      // [INVARIANT] It's 12:xx PM
      if (countdown.local_minute < 30) {
        console.warn('Are you testing for debugging purposes? You just passed noon. Proceeding anyway...');
      } else {
        console.log('Starting now... ' + countdown.local_generalString + ' ▶ Continuously sleep 1 hour at a time until tomorrow!');
        await p.waitForTimeout(60 * 60 * 1000.0);
        return false;
      }
    }

    return true;
  }
}

// Goal: Keep refreshing the page until the target date is visible... and then select the target date.
// Return: `true` if the date is available, `false` if we needed to refresh the page
async function refresh_until_date_available(p: Page, year_num: number, month_zerobased: number, long_month: string, short_month: string, day_num: number): Promise<boolean> {
  const short_date: string = short_month + ' ' + day_num;
  const long_date: string = long_month + ' ' + day_num;
  const yyyy_mm_dd: string = year_num + '-' + ((month_zerobased < 9) ? '0': '') + (month_zerobased + 1) + '-' + ((day_num < 10) ? '0' : '') + day_num;

   console.log('SEARCHING FOR ' + short_date + ' or ' + long_date);

   // We used to
   // `const mobile_reservations : Locator = p.getByRole('banner').getByText('Pickleball Reservations');`
   // but now we are more specific to be sure the date is showing (since we need it next)
   const mobile_reservations : Locator = p.getByTestId('scheduler-date-label');
 /*
- banner:
  - button ""
  - text: Scheduler
- text: ↓
- main
- contentinfo:
  - button "Home"
  - button "Calendar"
  - button "Select Action": +
  - button "Alerts"
  - button "More"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
*/

   const desktop_reservations : Locator = p.locator('div > span > i.fa-calendar').locator('xpath=..'); // so `.getByTestId('scheduler-toolbar-title')` doesn't work anymore?
   /*
- banner:
  - 'img "Lifetime Activities: Sunnyvale"'
  - text: Events, Camps, And Classes  Yuzisee Playwright 
  - button:
    - img: 
- main:
  - button "Today"
  - button "Previous day" [disabled]: 
  - button "Next day": 
  - text:  Sunday, November 29
  - textbox "Select date": 11/29/2026
  - text: Pickleball Reservations
  - button "Refresh scheduler": 
  - text: Pickleball 8:00 AM 8:30 AM 9:00 AM 9:30 AM 10:00 AM 10:30 AM 11:00 AM 11:30 AM 12:00 PM 12:30 PM 1:00 PM 1:30 PM 2:00 PM 2:30 PM 3:00 PM 3:30 PM 4:00 PM
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
    */

   // On Mobile it goes 'div[data-testid="scheduler-date-wrap"] > span[data-testid="scheduler-date-label"]' but
   // ...on Desktop it used to be 'div[data-testid="scheduler-date-label-wrap"] > span[data-testid="scheduler-date-label"]'
   // so 'scheduler-date-label' was the testid for both mobile & desktop view.
   const openclose_date_picker : Locator = mobile_reservations.or(desktop_reservations);
   // const openclose_date_picker : Locator = p.getByTestId('scheduler-date-label');
  try {
    await openclose_date_picker.waitFor({state: 'visible', timeout: 25 * 1000});
/*

<div id="react-portal-shell">
 <div aria-hidden="true" style="position: fixed; top: 0px; left: 0px; height: 2px; width: 0%; background-color: rgb(0, 0, 0); box-shadow: rgba(0, 0, 0, 0.15) 0px 0px 8px; opacity: 0; transition: width 0.2s, opacity 0.2s; transform: translateZ(0px); z-index: 9999;"></div>
 <div class="css-viwxw0 ant-app cr-theme-app css-var-_r_1_" style="min-height: inherit; width: inherit;">
  <div data-cr-area="online" style="display: contents; --ant-font-size-h1: 38px; --ant-line-height-h1: 46px; --ant-font-size-h2: 30px; --ant-line-height-h2: 38px; --ant-font-size-h3: 24px; --ant-line-height-h3: 32px; --ant-font-size-h4: 20px; --ant-line-height-h4: 28px; --ant-font-size-h5: 16px; --ant-line-height-h5: 24px; --ant-font-size-h6: 14px; --ant-line-height-h6: 22px;">
   <div aria-hidden="true" style="position: fixed; top: 0px; left: 0px; height: 2px; width: 0%; background-color: rgb(0, 0, 0); box-shadow: rgba(0, 0, 0, 0.15) 0px 0px 8px; opacity: 0; transition: width 0.2s, opacity 0.2s; transform: translateZ(0px); z-index: 9999;"></div>
   <div class="css-viwxw0 ant-app cr-theme-app css-var-_r_3_" style="min-height: inherit; width: inherit;">
   <div data-cr-area="online" style="display: contents; --ant-font-size-h1: 38px; --ant-line-height-h1: 46px; --ant-font-size-h2: 30px; --ant-line-height-h2: 38px; --ant-font-size-h3: 24px; --ant-line-height-h3: 32px; --ant-font-size-h4: 20px; --ant-line-height-h4: 28px; --ant-font-size-h5: 16px; --ant-line-height-h5: 24px; --ant-font-size-h6: 14px; --ant-line-height-h6: 22px;">
    <div class="acss-9xo5j0">

     <header class="acss-1n94zkg" style="background: rgb(255, 255, 255); color: rgb(37, 23, 48); border-bottom-width: medium; border-bottom-style: none; border-bottom-color: currentcolor;">
      <div class="acss-16x7a6s">
       <div class="ant-flex css-viwxw0 css-var-_r_3_ ant-flex-align-center ant-flex-vertical" style="flex-direction: column; flex-shrink: 0; gap: 12px;">
        <img alt="Lifetime Activities: Sunnyvale" class="acss-1cf2qsw" src="https://tgcstorage.blob.core.windows.net/court-reserve-13233/955ed4a0-9c62-4696-9f77-9e4ccaf68f1d.png">
       </div>
       <div class="acss-16orfwu">
        <div class="acss-qwh62q" data-nav-item="true" style="color: rgb(37, 23, 48);">Events, Camps, And Classes<i class="fa-solid fa-chevron-down" style="font-size: 10px;"></i></div>
	<div class="acss-qwh62q" data-nav-item="true" style="visibility: hidden; position: absolute;">Reservations<i class="fa-solid fa-chevron-down" style="font-size: 10px;"></i></div>
	<a href="/Online/Announcement/Index/13233" class="acss-qwh62q" data-nav-item="true" style="visibility: hidden; position: absolute;">Announcements<span class="acss-1h3k7n5">2</span></a>
       </div>
       <div class="acss-1iz8czs"><span class="acss-8eknmw ph-no-capture" style="color: rgb(37, 23, 48);">...</span><i class="fa-solid fa-chevron-down" style="font-size: 12px;"></i></div>
       <div class="acss-16zoppg ant-flex css-viwxw0 css-var-_r_3_ ant-flex-align-center ant-flex-justify-center" role="button" tabindex="0" data-testid="header-menu-btn" style="flex-direction: row; border-radius: 6px; height: 36px; width: 36px; color: rgb(37, 23, 48); flex: 0 0 auto;"><span class="anticon" role="img" style="pointer-events: none;"><i class="fa-solid fa-bars" style="font-size: 20px;"></i></span></div>
      </div>
     </header>

     <main class="acss-1p4r4hq">
      <div class="acss-1v9cgjm" data-area="online">
       <div class="acss-69nr4b">
        <div class="acss-tdi6tv" aria-hidden="true"></div>
	<div class="acss-lqn1ci" style="height: 616px;">
	 <div class="acss-kjcm91">
	  <div class="acss-xw783w">
	   <div class="acss-1cpq0dw">
	    <div class="acss-1jnno4e">

	     <button data-testid="scheduler-today-btn" type="button" class="ant-btn css-viwxw0 css-var-_r_3_ ant-btn-text ant-btn-color-default ant-btn-variant-text acss-d2woo2" style="--cr-btn-hover-bg: var(--ant-btn-bg-color-hover); --cr-btn-hover-border: var(--ant-btn-border-color-hover); --cr-btn-hover-color: var(--ant-btn-text-color-hover); --ant-btn-bg-color-container: var(--cr-field-bg, var(--ant-color-bg-container));"><span>Today</span></button>
	     <span class="acss-10xeonl" aria-hidden="true"></span>
	     <button data-testid="scheduler-prev-btn" aria-label="Previous day" type="button" class="ant-btn css-viwxw0 css-var-_r_3_ ant-btn-text ant-btn-color-default ant-btn-variant-text ant-btn-icon-only acss-d2woo2" disabled="" style="--cr-btn-hover-bg: var(--ant-btn-bg-color-hover); --cr-btn-hover-border: var(--ant-btn-border-color-hover); --cr-btn-hover-color: var(--ant-btn-text-color-hover); --ant-btn-bg-color-container: var(--cr-field-bg, var(--ant-color-bg-container));"><span class="ant-btn-icon"><i class="fa-regular fa-chevron-left" style="font-size: 12px;"></i></span></button>
	     <span class="acss-10xeonl" aria-hidden="true"></span>
	     <button data-testid="scheduler-next-btn" aria-label="Next day" type="button" class="ant-btn css-viwxw0 css-var-_r_3_ ant-btn-text ant-btn-color-default ant-btn-variant-text ant-btn-icon-only acss-d2woo2" style="--cr-btn-hover-bg: var(--ant-btn-bg-color-hover); --cr-btn-hover-border: var(--ant-btn-border-color-hover); --cr-btn-hover-color: var(--ant-btn-text-color-hover); --ant-btn-bg-color-container: var(--cr-field-bg, var(--ant-color-bg-container));"><span class="ant-btn-icon"><i class="fa-regular fa-chevron-right" style="font-size: 12px;"></i></span></button>
	     <span class="acss-10xeonl" aria-hidden="true"></span>
	     <div class="acss-nx00ap">
	      <span class="acss-14ktyov"><i class="fa-regular fa-calendar" style="font-size: 14px;"></i>Sunday, November 29</span>
	      <div class="acss-1wd3rdz">
	       <div class="ant-picker ant-picker-outlined acss-1p4r15s css-viwxw0 css-var-_r_3_ ant-picker-css-var">
	        <div class="ant-picker-input">
		 <input aria-invalid="false" autocomplete="off" data-testid="scheduler-date-picker" readonly="" size="12" placeholder="Select date" value="11/29/2026">
		 <span class="ant-picker-suffix">
		  <div class="acss-vtjx5e ant-flex css-viwxw0 css-var-_r_3_ ant-flex-align-center" style="flex-direction: row; gap: 6px;">
		   <span class="anticon acss-145xfvd" role="img" aria-hidden="true" style="height: var(--ant-line-height-p1, 20px); width: var(--ant-line-height-p1, 20px);"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="transparent" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-calendar-days" aria-hidden="true"><path d="M8 2v4"></path><path d="M16 2v4"></path><rect width="18" height="18" x="3" y="4" rx="2"></rect><path d="M3 10h18"></path><path d="M8 14h.01"></path><path d="M12 14h.01"></path><path d="M16 14h.01"></path><path d="M8 18h.01"></path><path d="M12 18h.01"></path><path d="M16 18h.01"></path></svg></span>
	          </div>
		 </span>
		</div>
	       </div>

	       <span aria-live="polite" class="acss-1ofzex2"></span>
	      </div>
	     </div>
	    </div>
	    <span class="acss-1b3llkr">Pickleball Reservations</span>
	   </div>
	   <div class="acss-oev34"></div>
          </div>
	  <div class="acss-7gwv64" style="position: relative;">
	   <div style="overflow: auto; height: 100%; position: relative; touch-action: auto; overscroll-behavior: none;">
	    <div style="min-height: 1164px; min-width: 248px;">
	     <div class="acss-198xqaf">
	      <div class="acss-1wvjhs3" role="button" aria-label="Refresh scheduler" style="min-height: 48px; display: flex; align-items: center; justify-content: center; cursor: pointer;"><i class="fa-regular fa-arrows-rotate" style="font-size: 16px;"></i></div>
	      <div class="acss-15al2uo" style="flex: 1 0 160px;"><span class="acss-14n698v">Pickleball</span></div>
             </div>
             <div class="acss-1q66mfy" style="position: relative;">
	      <div class="acss-1wvjhs3">
	       <div style="height: 0px;"></div>
	       <div class="acss-15qz5nd acss-1rw8q4s acss-if1fbc" style="height: 46px;">8:00 AM</div>
	       <div class="acss-15qz5nd" style="height: 46px;">8:30 AM</div>
	       <div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">9:00 AM</div>
	       <div class="acss-15qz5nd" style="height: 46px;">9:30 AM</div>
	       <div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">10:00 AM</div>
	       <div class="acss-15qz5nd" style="height: 46px;">10:30 AM</div>
	       <div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">11:00 AM</div>
	       <div class="acss-15qz5nd" style="height: 46px;">11:30 AM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">12:00 PM</div><div class="acss-15qz5nd" style="height: 46px;">12:30 PM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">1:00 PM</div><div class="acss-15qz5nd" style="height: 46px;">1:30 PM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">2:00 PM</div><div class="acss-15qz5nd" style="height: 46px;">2:30 PM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">3:00 PM</div><div class="acss-15qz5nd" style="height: 46px;">3:30 PM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">4:00 PM</div></div><div class="acss-5hxkkc" style="flex: 1 0 160px;"><div style="height: 0px;"></div><div class="acss-1k464as" style="height: 46px;"></div><div class="acss-1kykvf0" style="height: 46px;"></div><div class="acss-1k464as" style="height: 46px;"></div><div class="acss-1kykvf0" style="height: 46px;"></div><div class="acss-1k464as" style="height: 46px;"></div><div class="acss-1kykvf0" style="height: 46px;"></div><div class="acss-1k464as" style="height: 46px;"></div><div class="acss-1kykvf0" style="height: 46px;"></div><div class="acss-1k464as" style="height: 46px;"></div><div class="acss-1kykvf0" style="height: 46px;"></div><div class="acss-1k464as" style="height: 46px;"></div><div class="acss-1kykvf0" style="height: 46px;"></div><div class="acss-1k464as" style="height: 46px;"></div><div class="acss-1kykvf0" style="height: 46px;"></div><div class="acss-1k464as" style="height: 46px;"></div><div class="acss-1kykvf0" style="height: 46px;"></div><div class="acss-1k464as" style="height: 46px;"></div></div></div></div></div></div></div></div></div></div></main></div></div></div></div></div></div>
    ...
    <script> :hellip </script>
    <script> :hellip </script>
    <script> :hellip </script>

<div data-toast-portal="true"><div id="_r_6_" data-base-ui-portal=""><div tabindex="-1" role="region" aria-live="polite" aria-atomic="false" aria-relevant="additions text" aria-label="Notifications" class="acss-187atlg"></div></div><div id="_r_7_" data-base-ui-portal=""><div tabindex="-1" role="region" aria-live="polite" aria-atomic="false" aria-relevant="additions text" aria-label="Notifications" class="acss-1d81lj0"></div></div><div id="_r_8_" data-base-ui-portal=""><div tabindex="-1" role="region" aria-live="polite" aria-atomic="false" aria-relevant="additions text" aria-label="Notifications" class="acss-1eytrph"></div></div><div id="_r_9_" data-base-ui-portal=""><div tabindex="-1" role="region" aria-live="polite" aria-atomic="false" aria-relevant="additions text" aria-label="Notifications" class="acss-1rtijsj"></div></div><div id="_r_a_" data-base-ui-portal=""><div tabindex="-1" role="region" aria-live="polite" aria-atomic="false" aria-relevant="additions text" aria-label="Notifications" class="acss-o0igdn"></div></div><div id="_r_b_" data-base-ui-portal=""><div tabindex="-1" role="region" aria-live="polite" aria-atomic="false" aria-relevant="additions text" aria-label="Notifications" class="acss-1p9ue1h"></div></div></div>
 */
  } catch (e) {
    if (e instanceof errors.TimeoutError) {
      console.warn((await p.locator('body').innerHTML()) + "\r\n\r\nNo scheduler-toolbar-title right now? What should we be looking for instead?");
      await p.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );
      await p.screenshot({ path: 'scheduler-toolbar-title_' + (new Date()).valueOf() + '.png', fullPage: true });
    }
    throw e;
  }
  console.log('Quickjump if possible to ' + yyyy_mm_dd);

  /*
  <div class="acss-oev34">
    <div class="ant-spin ant-spin-sm ant-spin-spinning ant-spin-section css-ry7cab css-var-_r_3_" aria-live="polite" aria-busy="true">
      <span class="ant-spin-dot-holder"><span class="ant-spin-dot ant-spin-dot-spin">
        <i class="ant-spin-dot-item"></i><i class="ant-spin-dot-item"></i><i class="ant-spin-dot-item"></i><i class="ant-spin-dot-item"></i>
      </span></span>
    </div>
  </div>

  :vellip

  <div class="acss-695egb">
    <div class="ant-spin ant-spin-lg ant-spin-spinning ant-spin-section css-ry7cab css-var-_r_3_" aria-live="polite" aria-busy="true">
      <span class="ant-spin-dot-holder"><span class="ant-spin-dot ant-spin-dot-spin">
        <i class="ant-spin-dot-item"></i>
	<i class="ant-spin-dot-item"></i>
	<i class="ant-spin-dot-item"></i>
	<i class="ant-spin-dot-item"></i>
      </span></span>
    </div>
  </div>
  */
   await expect(p.locator(GENERIC_SPINNER)).toHaveCount(0, {timeout: 9 * 1000});
   // console.log('No more spinner. Proceed.');

   // DESKTOP
   /*
- banner:
  - 'img "Lifetime Activities: Sunnyvale"'
  - text: Events, Camps, And Classes  Reservations  :hellip 
- main:
  - button "Today"
  - button "Previous day" [disabled]: 
  - button "Next day": 
  - text:  Sunday, November 1
  - textbox "Select date": 11/01/2026
  - text: Pickleball Reservations
  - button "Refresh scheduler": 
  - text: Pickleball 10:30 AM 11:00 AM 11:30 AM 12:00 PM 12:30 PM 1:00 PM 1:30 PM 2:00 PM 2:30 PM 3:00 PM 3:30 PM 4:00 PM 4:30 PM 5:00 PM 5:30 PM 6:00 PM 6:30 PM 7:00 PM 7:30 PM
  - button "Reserve"
  - text: None Available None Available
  - button "Reserve"
  - text: None Available
  - button "Reserve"
  - text: None Available None Available
  - button "Reserve"
  - text: None Available
  - button "Reserve"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
    */

   // MOBILE
   /*
- banner:
  - button ""
  - text: Pickleball Reservations
- text: ↓
- main:
  - button "Today"
  - button "" [disabled]
  - text:  Sun, Nov 1
  - button ""
  - button "Refresh scheduler": 
  - text: Pickleball 10:30 AM 11:00 AM 11:30 AM 12:00 PM 12:30 PM 1:00 PM 1:30 PM 2:00 PM 2:30 PM 3:00 PM 3:30 PM 4:00 PM 4:30 PM 5:00 PM 5:30 PM 6:00 PM 6:30 PM 7:00 PM 7:30 PM
  - button "Reserve"
  - text: None Available None Available
  - button "Reserve"
  - text: None Available
  - button "Reserve"
  - text: None Available None Available
  - button "Reserve"
  - text: None Available
  - button "Reserve"
- contentinfo:
  - button "Home"
  - button "Calendar"
  - button "Select Action": +
  - button "Alerts"
  - button "More"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"

    */

  try {
    await openclose_date_picker.waitFor({state: 'visible', timeout: 20 * 1000});
  } catch (e) {
    if (e instanceof errors.TimeoutError) {
      // Strange because https://github.com/yuzisee/nixos-config/actions/runs/43943628104/attempts/1
      // would "Error: The action 'Book within 6 hours' has timed out after 30 minutes." after

      // WAKEUP: 2026-11-16T19:59:56.982Z UTC
      // BEGIN LONG WAIT
      // SEARCHING FOR Nov 24 or November 24
      // Quickjump if possible to 2026-11-24

      console.warn((await p.locator('body').innerHTML()) + "\r\n\r\nNo scheduler-date-label anymore? What is it then?");
      await p.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );
      await p.screenshot({ path: 'scheduler-date-label_' + (new Date()).valueOf() + '.png', fullPage: true });
    }

    throw e;
  }

    // Case study: August 1, 2026 was on a Saturday, so it reads Sunday 2nd, Sunday 9th, Sunday 16th, Sunday 23nd, Sunday 30th... leaving Monday Aug 31 on the bottom row of the calendar.
    // Case study: The only worse scenario would be if the 1st was a Sunday and the month has 31 days. That would make Tuesday the 31st, and we'd only be able to access the first 5 days of next month in RISKY_BUT_FASTER mode.
    let RISKY_BUT_FASTER: boolean = ((day_num < 6) || (8 < day_num));

    // Are we already on the correct date?
    const mobile_date_format : Locator = mobile_reservations.getByText(short_date, {exact: false});
    const desktop_date_format : Locator = desktop_reservations.getByText(long_date, {exact: false});
    if (await (mobile_date_format.or(desktop_date_format).isVisible())) {
      // [!TIP]
      // If you get here, you should see it print 'MAIN LOOP' later

      // SUCCESS!
      // ↓ ↓
      return true;
      // ^^^ EARLY RETURN
      // ==============================================================
    }


    console.log('Opening datepicker');
      await openclose_date_picker.click();
      let calendar_el: Locator = p.locator('table.ant-picker-content');
    console.log('Waiting for calendar to open');
      await calendar_el.waitFor({state: 'visible'});

      //console.log('MOBILE OR DESKTOP?');
      //await p.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );
      // DESKTOP
      /*

- banner:
  - 'img "Lifetime Activities: Sunnyvale"'
  - text: Events, Camps, And Classes  Reservations  Firstname Lastname 
- main:
  - button "Today"
  - button "Previous day" [disabled]: 
  - button "Next day": 
  - text:  Sunday, November 1
  - textbox "Select date": 11/01/2026
  - text: Pickleball Reservations
  - button "Refresh scheduler": 
  - text: Pickleball 8:00 AM 8:30 AM 9:00 AM 9:30 AM 10:00 AM 10:30 AM 11:00 AM 11:30 AM 12:00 PM 12:30 PM 1:00 PM 1:30 PM 2:00 PM 2:30 PM 3:00 PM 3:30 PM 4:00 PM
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- button "Last year (Control + left)"
- button "Previous month (PageUp)"
- button "Choose a month": Nov
- button "Choose a year": "2026"
- button "Next month (PageDown)"
- button "Next year (Control + right)"
- table:
  - rowgroup:
    - row "Su Mo Tu We Th Fr Sa":
      - columnheader "Su"
      - columnheader "Mo"
      - columnheader "Tu"
      - columnheader "We"
      - columnheader "Th"
      - columnheader "Fr"
      - columnheader "Sa"
  - rowgroup:
    - row "1 2 3 4 5 6 7":
      - cell "1"
      - cell "2"
      - cell "3"
      - cell "4"
      - cell "5"
      - cell "6"
      - cell "7"
    - row "8 9 10 11 12 13 14":
      - cell "8"
      - cell "9"
      - cell "10"
      - cell "11"
      - cell "12"
      - cell "13"
      - cell "14"
    - row "15 16 17 18 19 20 21":
      - cell "15"
      - cell "16"
      - cell "17"
      - cell "18"
      - cell "19"
      - cell "20"
      - cell "21"
    - row "22 23 24 25 26 27 28":
      - cell "22"
      - cell "23"
      - cell "24"
      - cell "25"
      - cell "26"
      - cell "27"
      - cell "28"
    - row "29 30 1 2 3 4 5":
      - cell "29"
      - cell "30"
      - cell "1"
      - cell "2"
      - cell "3"
      - cell "4"
      - cell "5"
    - row "6 7 8 9 10 11 12":
      - cell "6"
      - cell "7"
      - cell "8"
      - cell "9"
      - cell "10"
      - cell "11"
      - cell "12"
- list:
  - listitem: Today

       */

      // MOBILE
      /*
- banner:
  - button ""
  - text: Pickleball Reservations
- text: ↓
- main:
  - button "Today"
  - button "" [disabled]
  - text:  Sun, Nov 1
  - button ""
  - button "Refresh scheduler": 
  - text: Pickleball 11:00 AM 11:30 AM 12:00 PM 12:30 PM 1:00 PM 1:30 PM 2:00 PM 2:30 PM 3:00 PM 3:30 PM 4:00 PM 4:30 PM 5:00 PM 5:30 PM 6:00 PM 6:30 PM 7:00 PM 7:30 PM None Available None Available
  - button "Reserve"
  - text: None Available
  - button "Reserve"
  - text: None Available None Available
  - button "Reserve"
  - text: None Available
  - button "Reserve"
- contentinfo:
  - button "Home"
  - button "Calendar"
  - button "Select Action": +
  - button "Alerts"
  - button "More"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- button "Last year (Control + left)"
- button "Previous month (PageUp)"
- button "Choose a month": Nov
- button "Choose a year": "2026"
- button "Next month (PageDown)"
- button "Next year (Control + right)"
- table:
  - rowgroup:
    - row "Su Mo Tu We Th Fr Sa":
      - columnheader "Su"
      - columnheader "Mo"
      - columnheader "Tu"
      - columnheader "We"
      - columnheader "Th"
      - columnheader "Fr"
      - columnheader "Sa"
  - rowgroup:
    - row "1 2 3 4 5 6 7":
      - cell "1"
      - cell "2"
      - cell "3"
      - cell "4"
      - cell "5"
      - cell "6"
      - cell "7"
    - row "8 9 10 11 12 13 14":
      - cell "8"
      - cell "9"
      - cell "10"
      - cell "11"
      - cell "12"
      - cell "13"
      - cell "14"
    - row "15 16 17 18 19 20 21":
      - cell "15"
      - cell "16"
      - cell "17"
      - cell "18"
      - cell "19"
      - cell "20"
      - cell "21"
    - row "22 23 24 25 26 27 28":
      - cell "22"
      - cell "23"
      - cell "24"
      - cell "25"
      - cell "26"
      - cell "27"
      - cell "28"
    - row "29 30 1 2 3 4 5":
      - cell "29"
      - cell "30"
      - cell "1"
      - cell "2"
      - cell "3"
      - cell "4"
      - cell "5"
    - row "6 7 8 9 10 11 12":
      - cell "6"
      - cell "7"
      - cell "8"
      - cell "9"
      - cell "10"
      - cell "11"
      - cell "12"
- list:
  - listitem: Today

       */

      let day_chooser_el: Locator = calendar_el.locator('tbody');
      let quickjump_day_el : Locator = day_chooser_el.getByTitle(yyyy_mm_dd).first();

      let month_chooser_el: Locator = p.locator('div.ant-picker-header');
      let correct_month_shown: Locator = month_chooser_el.getByRole('button', {name: 'Choose a month'});
      let month_shown : string | null = await correct_month_shown.textContent();

      // Recent example, if you want to take a look: https://github.com/yuzisee/nixos-config/actions/runs/45253196389/attempts/1
      console.log("Current month: " + JSON.stringify(month_shown) + " vs. " + long_month + " or " + short_month);

      if ((month_shown != short_month) && (month_shown != long_month)) {
        // [INVARIANT]: A different month is showing than the one we want. Try to switch using the switcher.

        const quickjump_visible : boolean = await quickjump_day_el.isVisible();
	let quickjump_day_el_disabled : boolean | undefined;
        if (quickjump_visible) {
          quickjump_day_el_disabled = (await quickjump_day_el.getAttribute('class'))?.split(' ').includes('ant-picker-cell-disabled');
        } else {
          quickjump_day_el_disabled = undefined;
        }
        // await locator.evaluate(el => el.classList.contains('ant-picker-cell-disabled'));

	// e.g. 'Monday, February 2, 2026'
        if (quickjump_visible && (quickjump_day_el_disabled === false)) {
          // Quickly jump to the day we want, otherwise it could slow us down an extra second or two!
          await quickjump_day_el.click();
          return true;
	} else {
	  if (RISKY_BUT_FASTER) {
            console.log("Couldn't find the k-other-month " + long_month + "'s " + day_num + ' yet either. Did you wake from sleep too early? Refresh now & try again → ' + (new Date().toISOString()) + ' UTC');
            // Don't bother clicking the month selector and the month and waiting for it to re-animate. That can burn 1.6s+ and we don't really gain anything.
            await p.reload();
            return false;
          }

          // Switch months the fragile way, then...

          // <button type="button" aria-label="Next month (PageDown)" tabindex="-1" class="ant-picker-header-next-btn"><span class="ant-picker-next-icon"></span></button>
	  // <button type="button" aria-label="Next month (PageDown)" tabindex="-1" class="ant-picker-header-next-btn"><span class="ant-picker-next-icon"></span></button>
          await month_chooser_el.getByRole('button', {name: 'Next month', exact: false}).click();
          let target_month : string | null = await correct_month_shown.textContent();
          if ((target_month != short_month) && (target_month != long_month)) {
            await month_chooser_el.ariaSnapshot().then(function(val) { console.log(val); } );
            console.log('Month ' + long_month + ' not yet selectable (did you wake from sleep too early?)... so refresh @ ' + (new Date().toISOString()) + ' UTC');
            await calendar_el.ariaSnapshot().then(function(val) { console.log(val); } );
            await p.reload();
            return false;
          }
	}

	// end if different month
      }

      /*
      console.log(
        "Ready for " + yyyy_mm_dd + "\r\n\r\n" +
        (await day_chooser_el.first().evaluate(el => el.innerHTML))
      );
     */
      // [INVARIANT]: OK good! We're should be on the correct month now.
      await expect(quickjump_day_el).toBeVisible();

      let target_day_el_disabled : boolean | undefined = (await quickjump_day_el.getAttribute('class'))?.split(' ').includes('ant-picker-cell-disabled');
      if ((await quickjump_day_el.isVisible()) && (target_day_el_disabled === false)) {
        await quickjump_day_el.click();
        if (await desktop_reservations.isVisible()) {
	  await desktop_reservations.click(); // On mobile, the datepicker closes by itself. On desktop, this de-focuses the date-picker so it goes away.
	}
        // await expect(calendar_el).toHaveCount(0, {timeout: 1.5 * 1000}); // Shouldn't take more than 1.5 seconds to close the date-picker?
        return true;
      } else {
        await month_chooser_el.ariaSnapshot().then(function(val) { console.log(val); } );
        console.log('Day ' + day_num + ' not yet selectable (did you wake from sleep too early?), refresh @ ' + (new Date().toISOString()) + ' UTC');
        await calendar_el.ariaSnapshot().then(function(val) { console.log(val); } );
        await p.reload();
        return false;
      }

}

interface BookingSlotPayload {
  Id: string;
  Title: null;
  Description: null;
  IsAllDay: false;
  Start: string;
  End: string;
  StartTimezone: null;
  EndTimezone: null;
  RecurrenceRule: null;
  RecurrenceException: null;
  CourtType: "Pickleball";
  AvailableCourts: number;
  IsClosed: boolean;
  IsInPast: boolean;
  IsWaitListSlot: false;
  ShowWaitList: false;
  WaitListCount: number | null;
  IsAvailableTemplate: false;
  IsCourtAssignmentHiddenOnPortal: false;
  MemberIds: number[];
  AvailableCourtIds: number[];
  QueuedMembers: number[];
  ShowCourtWaitlistOrderNumber: false;
  CourtTypeId: number;
  /*
            "Id": "Pickleball11/04/2026 16:00:00",
            "Title": null,
            "Description": null,
            "IsAllDay": false,
            "Start": "\/Date(1793808000000)\/",
            "End": "\/Date(1793809800000)\/",
            "StartTimezone": null,
            "EndTimezone": null,
            "RecurrenceRule": null,
            "RecurrenceException": null,
            "CourtType": "Pickleball",
            "AvailableCourts": 3,
            "IsClosed": false,
            "IsInPast": false,
            "IsWaitListSlot": false,
            "ShowWaitList": false,
            "WaitListCount": null,
            "IsAvailableTemplate": false,
            "IsCourtAssignmentHiddenOnPortal": false,
            "MemberIds": [],
            "AvailableCourtIds": [
                52038,
                52039,
                52055
            ],
            "QueuedMembers": [],
            "ShowCourtWaitlistOrderNumber": false,
            "CourtTypeId": 9
       */
}
interface ReadConsolidated {
  Data: Array<BookingSlotPayload>;
  Total: number;
  AggregateResults: null;
  Errors: null;
}

async function book_best_slot(p: Page, target_ampm: 'AM' | 'PM'): Promise<string> {

  await expect(p.locator(GENERIC_SPINNER)).toHaveCount(0, {timeout: 4 * 1000}); // Just make sure we aren't still loading. We need all the rows to be populated before we continue.

  const interceptSlotsData : Promise<Response> = p.waitForResponse(response =>
    // https://mobileapp.courtreserve.com/Online/Reservations/ReadConsolidated/13233?page=1&pageSize=1000&take=1000&skip=0&jsonData={"orgId":13233,"timeZone":"America/Los_Angeles","browserTimeZone":"America/Vancouver","uiCulture":"en-US","costTypeId":141205,"customSchedulerId":16984,"reservationMinInterval":30,"selectedCourtIds":"52055,52038,52039,52051,52052,52033,52034,52056,52057,52041,52042,52049","selectedInstructorIds":"","memberIds":"","memberFamilyId":null,"embedCodeId":null,"isAdmin":false,"hideReservationDetailsOnMemberPortalScheduler":true,"openMatchesOnly":false,"requestData":"xuwoikBZZJqPUChS7Y2y4%2fkr8SExSV6J5Tsl7DiCX08aTtYL4kHc%2fPsTCemfz9KaXC0rCKGtuIEKfjEwqo4tixjft3qctZElQaeiZz29g4H%2fgxWocPJyy0WoEljrjxnVu1wTRmGztq5%2fzZXKC5ygEgC85wwyeiszSh6oCC7SCKpDq2K99GR0gXtcsyE3OrVHsV3ED%2bPCN3g%3d","shortDto":true,"kendoDate":{"year":2026,"month":11,"day":4}}
    (response.url().indexOf('mobileapp.courtreserve.com/Online/Reservations/ReadConsolidated') != -1) && (response.status() === 200) && (response.request().method() === 'GET')
  );
  const intercept_fetch_slots_data : Locator = p.getByRole('main').getByRole('button', {name: 'Refresh scheduler'});
  await intercept_fetch_slots_data.click();
  console.log('Waiting to intercept AJAX response data after ' + (await intercept_fetch_slots_data.innerHTML()));
  const slotsDataJsonObj : Response = await interceptSlotsData;
  console.log('What is the response type ' + slotsDataJsonObj);
  // console.log('What is the response content ' + (await slotsDataJsonObj.body()));
  const read_consolidated : ReadConsolidated = await slotsDataJsonObj.json();
  console.log('What is the response content ' + JSON.stringify(read_consolidated));

  await expect(p.locator(GENERIC_SPINNER)).toHaveCount(0, {timeout: 4 * 1000}); // Just make sure we aren't still loading. We need all the rows to be populated before we continue.

  let schedule_parent : Locator = intercept_fetch_slots_data.locator('xpath=..').locator('xpath=..');
  let schedule_el : Locator = schedule_parent.locator('> :last-child'); // <div class="acss-1q66mfy" style="position: relative;">

  let schedule_two_columns = await schedule_el.locator('> *').all() as [Locator, Locator]; // all children
  // e.g.
  // <div class="acss-1wvjhs3"> ... </div>
  // <div class="acss-5hxkkc" style="flex: 1 0 160px;"> ... </div>

  if (schedule_two_columns.length != 2) {
    await schedule_el.ariaSnapshot().then(function(val) { console.log(val); } );
    throw new Error('Oh? So far we assume there are two columns: One for times and one for reserve buttons ' + (await schedule_el.innerHTML()));
  }
  // console.log('schedule_parent: ' + (await schedule_parent.getAttribute('style')));
  // console.log('schedule_el: ' + (await schedule_el.getAttribute('class')) + " ... " + (await schedule_el.getAttribute('style')));
  // console.log('schedule_two_columns[0]: ' + (await schedule_two_columns[0].getAttribute('class')));
  // console.log('schedule_two_columns[1]: ' + (await schedule_two_columns[1].getAttribute('class')) + ' ... ' + (await schedule_two_columns[1].getAttribute('style')));

  let time_start_els : Locator = schedule_two_columns[0].locator('> *'); // all children
  const matching_btn_els : Locator = schedule_two_columns[1].locator('> *'); // all children

  let alreadybooked_num: number = 0;
  let all_times_chronological : string[] = [];
  let reservable_slots: Map<string, BookingSlotPayload> = new Map<string, BookingSlotPayload>();
  // for(var reserve_idx=0; reserve_idx < matching_btn_els_orig_count; ++reserve_idx) {
  for (const each_slot of read_consolidated.Data) {
  // for (const each_slot: BookingSlotPayload of read_consolidated.Data) {
    let slot_time_display : string = (await localtime_slotstart(p, each_slot)).local_shortTime;
    if (each_slot.AvailableCourts == 0) {
      alreadybooked_num += 1;
    } else {
      reservable_slots.set(slot_time_display, each_slot);
    }

    all_times_chronological.push(slot_time_display);
  } // end for each_slot

  console.log('READY: ' + (alreadybooked_num) + ' booked ↔ available ' + (reservable_slots.size));

  var reserveTimesChronological: string[] = [];
  // for (const [data_time, r_slot]: [string, BookingSlot] of reservable_slots.entries()) {
  for (const [data_time, r_slot] of reservable_slots.entries()) {
    let log_msg : string = r_slot.CourtType + '.' + r_slot.Id + ' | ×' + r_slot.AvailableCourts + ' @ ' + r_slot.Start + ' → ' + r_slot.End;
    // *********************
    // Choose specific times... e.g. the earliest timeslot available starting from 7pm or earlier
    // *********************
    if (data_time.indexOf(target_ampm) == -1) {
      console.log(data_time + ' NOT OUR TARGET: ' + log_msg);
    } else {
      const reserve_btn_hour: number = Number(data_time.split(':')[0]);
      if ((reserve_btn_hour == 12) || (reserve_btn_hour < EARLIEST_HOUR_TO_BOOK)) {
        console.log(data_time + ' TOO EARLY: ' + log_msg);
      } else {
        console.log(data_time + ' RESERVABLE: ' + log_msg);
        reserveTimesChronological.push(data_time);
      }
    }
  }

  const reserveTimes: Array<string> = topPriorityFullHourReservable(reserveTimesChronological, FAVOURITE_TIMES_BEST_FIRST[target_ampm]);

  console.log('FULL HOUR BOOKABLE, best first = ' + JSON.stringify(reserveTimes));

  while(reserveTimes.length > 0) {
    const earliestSatisfactoryTime: string = reserveTimes.shift()!; // assuming we parse the DOM in chronological order (and why wouldn't we?)
    let target_visible_idx : number = all_times_chronological.indexOf(earliestSatisfactoryTime);

    let abort_after_n_lazyloads : number = 8;
    let lazyload_dbg_history : string[] = [];
    const lefthand_match : Locator = time_start_els.getByText(earliestSatisfactoryTime);
    while (!(await lefthand_match.isVisible())) {

      if (--abort_after_n_lazyloads <= 0) {
          throw Error("Scrolling doesn't work? We scrolled past all of " + JSON.stringify(lazyload_dbg_history) + ' but we want #' + target_visible_idx);
      }

      let current_visible_timerows : string[] = await time_start_els.allTextContents();
      let midpoint_visible_timerow : string | undefined = current_visible_timerows[Math.floor(current_visible_timerows.length / 2)];


      if (current_visible_timerows.length <= 1) {
        throw Error('Huh? No times along the left side? What are we meant to do then?');
      }
      if (midpoint_visible_timerow === undefined) {
        throw Error('Huh? Missing times along the left side? Did the page fail to render? ' + (await time_start_els.innerHTML()));
      }

      let midpoint_visible_idx : number = all_times_chronological.indexOf(midpoint_visible_timerow);

      console.warn('Scrolling until we can see ' + earliestSatisfactoryTime + " because so far it's only " + JSON.stringify(current_visible_timerows));
      console.log(midpoint_visible_timerow + ' is currently visible at roughly ' + midpoint_visible_idx + ' of ' + current_visible_timerows.length + ' but we would like to get to ' + target_visible_idx);

      lazyload_dbg_history.push(midpoint_visible_timerow + ' @ API Entry #' + midpoint_visible_idx);

      if (target_visible_idx < midpoint_visible_idx) {
        await time_start_els.first().scrollIntoViewIfNeeded();
      } else if (midpoint_visible_idx < target_visible_idx) {
        await time_start_els.last().scrollIntoViewIfNeeded();
      } else {
        // exact match? OKAY good!
	break;
      }
    } // end while (w.r.t. scrolling)

    // INVARIANT: If you get here, the target time **is** visible, at least on the left-hand side.

    if ((await time_start_els.count()) != (await matching_btn_els.count())) {
      // <div style="height: 0px;"></div><div class="acss-15qz5nd acss-1rw8q4s acss-if1fbc" style="height: 46px;">8:00 AM</div><div class="acss-15qz5nd" style="height: 46px;">8:30 AM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">9:00 AM</div><div class="acss-15qz5nd" style="height: 46px;">9:30 AM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">10:00 AM</div><div class="acss-15qz5nd" style="height: 46px;">10:30 AM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">11:00 AM</div><div class="acss-15qz5nd" style="height: 46px;">11:30 AM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">12:00 PM</div><div class="acss-15qz5nd" style="height: 46px;">12:30 PM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">1:00 PM</div><div class="acss-15qz5nd" style="height: 46px;">1:30 PM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">2:00 PM</div><div class="acss-15qz5nd" style="height: 46px;">2:30 PM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">3:00 PM</div><div class="acss-15qz5nd" style="height: 46px;">3:30 PM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">4:00 PM</div><div class="acss-15qz5nd" style="height: 46px;">4:30 PM</div><div class="acss-15qz5nd acss-1rw8q4s" style="height: 46px;">5:00 PM</div><div class="acss-15qz5nd" style="height: 46px;">5:30 PM</div>
      // (but it should go to 7:30pm so something is wrong) vs.
      // <div style="height: 0px;"></div><div class="acss-rlrib0" role="button" tabindex="0" data-testid="consolidated-reserve-slot" style="height: 46px;">Reserve</div><div class="acss-1j10ohc" role="button" tabindex="0" data-testid="consolidated-reserve-slot" style="height: 46px;">Reserve</div><div class="acss-kto64s" style="height: 46px;">None Available</div><div class="acss-15n11k0" style="height: 46px;">None Available</div><div class="acss-kto64s" style="height: 46px;">None Available</div><div class="acss-1j10ohc" role="button" tabindex="0" data-testid="consolidated-reserve-slot" style="height: 46px;">Reserve</div><div class="acss-rlrib0" role="button" tabindex="0" data-testid="consolidated-reserve-slot" style="height: 46px;">Reserve</div><div class="acss-1j10ohc" role="button" tabindex="0" data-testid="consolidated-reserve-slot" style="height: 46px;">Reserve</div><div class="acss-rlrib0" role="button" tabindex="0" data-testid="consolidated-reserve-slot" style="height: 46px;">Reserve</div><div class="acss-1j10ohc" role="button" tabindex="0" data-testid="consolidated-reserve-slot" style="height: 46px;">Reserve</div><div class="acss-rlrib0" role="button" tabindex="0" data-testid="consolidated-reserve-slot" style="height: 46px;">Reserve</div><div class="acss-1j10ohc" style="height: 46px;" role="button" tabindex="0" data-testid="consolidated-reserve-slot">Reserve</div><div class="acss-rlrib0" style="height: 46px;" role="button" tabindex="0" data-testid="consolidated-reserve-slot">Reserve</div><div class="acss-1j10ohc" style="height: 46px;" role="button" tabindex="0" data-testid="consolidated-reserve-slot">Reserve</div><div class="acss-rlrib0" style="height: 46px;" role="button" tabindex="0" data-testid="consolidated-reserve-slot">Reserve</div><div class="acss-1j10ohc" style="height: 46px;" role="button" tabindex="0" data-testid="consolidated-reserve-slot">Reserve</div><div class="acss-rlrib0" style="height: 46px;" role="button" tabindex="0" data-testid="consolidated-reserve-slot">Reserve</div><div class="acss-1j10ohc" style="height: 46px;" role="button" tabindex="0" data-testid="consolidated-reserve-slot">Reserve</div><div class="acss-rlrib0" style="height: 46px;" role="button" tabindex="0" data-testid="consolidated-reserve-slot">Reserve</div><div class="acss-15n11k0" style="height: 46px;">None Available</div>
      console.warn('time_start_els: ' + (await time_start_els.count()));
      console.warn('matching_btn_els: ' + (await matching_btn_els.count()));

      try {
        // Let's wait to see if it finishes loading.
        await expect.poll(async () => {
          return ((await time_start_els.count()) == (await matching_btn_els.count()));
        }, {timeout: 1.75 * 1000}).toBe(true);
      } catch (e) {
        // I guess maybe one of them didn't finish loading yet?
        if (e instanceof Error) {
          console.warn('Hmm, is there no way to easily describe each reserve link with its timeslot? ' + e.toString());
        } else {
          throw e;
        }
      }
    } // end if time_start_els.count() != matching_btn_els.count()

/*
  const matching_btn_els_orig_count : number = await matching_btn_els.count();

    try {
      await expect(schedule_two_columns[0].locator('> *')).toHaveCount(matching_btn_els_orig_count, {timeout: 17 * 1000});
    } catch (error) {
      await schedule_two_columns[0].ariaSnapshot().then(function(val) { console.warn(val); } );

      console.log('↑ ' + visible_now_times.length + '  ' + matching_btn_els_orig_count + ' ↓');
      await schedule_two_columns[1].ariaSnapshot().then(function(val) { console.warn(val); } );
      console.warn((await schedule_two_columns[0].innerHTML()) + "\r\n\r\n COMPARING: " + (await schedule_two_columns[0].locator('> *').count()));
      throw new Error(error.message + " I hope there is a reliable solution to this! .... \r\n\r\n" + (await schedule_two_columns[1].innerHTML()));
    }

  */

    console.log('If you get here, hopefully we see time_start_els (length=' + (await time_start_els.count()) + ') with the same size as matching_btn_els (length=' + (await matching_btn_els.count()) + ')')

    const visible_row_times : string[] = await time_start_els.allTextContents();
    const target_row_ordinal : number = visible_row_times.indexOf(earliestSatisfactoryTime);

    if (target_row_ordinal == -1) {
      throw Error('Still not visible? Where did ' + earliestSatisfactoryTime + ' go? We just saw it! ' + JSON.stringify(visible_row_times));
    }

    console.log('Found ' + earliestSatisfactoryTime + ' row containing ' + visible_row_times[target_row_ordinal] + ' expected to be rendered at n=' + target_row_ordinal + ' of ' + JSON.stringify(visible_row_times));

    // target_row_ordinal searches through visible_row_times which ALSO has an empty element at the front!
    // so `matching_btn_els.nth(0)` is the first row (which is a blank row, in fact) and so you'll hopefully never have `target_row_ordinal == 0`
    // so `matching_btn_els.nth(1)` is what we would want if `target_row_ordinal == 1` since it's the first booking slot (i.e. "8:00 AM")
    const ready_to_book_el: Locator = matching_btn_els.nth(target_row_ordinal);

    await matching_btn_els.nth(0).evaluate( function(el) { el.style.backgroundColor = 'yellow'; });
    await time_start_els.nth(0).evaluate( function(el) { el.style.backgroundColor = 'yellow'; });
    await matching_btn_els.nth(1).evaluate( function(el) { el.style.backgroundColor = 'aqua'; });
    await time_start_els.nth(1).evaluate( function(el) { el.style.backgroundColor = 'aqua'; });

    await ready_to_book_el.evaluate( function(el) { el.style.backgroundColor = 'lime'; });
    await time_start_els.nth(target_row_ordinal).evaluate( function(el) { el.style.backgroundColor = 'lime'; });

   /*
    const scheduler_id_from_url : Url = new URL(p.url());
    const scheduler_id : string = scheduler_id_from_url.searchParams.get('sId');

    const manual_reserve_get: string = await p.evaluate(
      // https://mobileapp.courtreserve.com/Online/ReservationsApi/CreateReservation/13233?isApiCall=true&start=2026-11-04T08%3A30%3A00&end=2026-11-04T09%3A00%3A00&courtType=Pickleball&customSchedulerId=16984&isConsolidated=true
      // https://mobileapp.courtreserve.com/Online/ReservationsApi/CreateReservation/13233?isApiCall=true&start=2026-11-04T08:30:00&end=2026-11-04T09:00:00&courtType=Pickleball&customSchedulerId=16984&isConsolidated=true
      HttpXMLRequest
      scheduler_id_from_url
    );
   */
    console.log(
      'Just for the record, the corresponding row header is ' +
      (await time_start_els.nth(target_row_ordinal).innerHTML())
    );
    await p.screenshot({ path: 'please-click-correctly_' + (new Date()).valueOf() + '.png', fullPage: true });
    const abort_after_ms : number = 2999;
    try {
      await ready_to_book_el.click({timeout: abort_after_ms});
      // SUCCESS!
      return earliestSatisfactoryTime;
    } catch (e) {
      if (e instanceof errors.TimeoutError) {
	console.log("Wasn't able to click " + earliestSatisfactoryTime + ' after ' + abort_after_ms + 'ms... but if the why-not-click_*.png screenshot looks good, maybe bump abort_after_ms higher?');
        await p.screenshot({ path: 'why-not-click_' + (new Date()).valueOf() + '.png', fullPage: true });
      } else {
        throw e;
      }
    }

    // end while (w.r.t. reserveTimes)
  }

  // [INVARIANT] If you get here, nothing was bookable for a full hour

  await p.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );
  throw new Error('Nothing bookable on the target date. We are too late. There is nothing we can do at this point, sorry!');
}

async function wait_for_lottery(p: Page) : Promise<boolean> {
   const is_lottery_time: SerializedDate = await localtime_datenow(p, undefined);

    console.log('=== ↓ immediately_after_save ===')
    await p.locator('body').first().ariaSnapshot().then(function(val) { console.log(val); } );
    console.log( await p.locator('body').first().evaluate(el => el.innerHTML) );
   // <button data-testid="reservation-mobile-submit-btn" type="button" class="ant-btn css-ry7cab css-var-_r_3_ ant-btn-primary ant-btn-color-primary ant-btn-variant-solid acss-kxblvm" style="flex: 1 1 0%; min-width: 286px; pointer-events: none;">
   //   <span class="anticon acss-1joy8be" role="img">
   //     <svg xmlns="http://www.w3.org/2000/svg" width="1.5em" height="1.5em" viewBox="0 0 24 24" fill="transparent" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-loader-circle" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56"></path></svg>
   //   </span>
   // </button>
   // :darr
   // <button data-testid="reservation-mobile-submit-btn" type="button" class="ant-btn css-ry7cab css-var-_r_3_ ant-btn-primary ant-btn-color-primary ant-btn-variant-solid acss-kxblvm" style="flex: 1 1 0%;"><span>Confirm</span></button>
   if (is_lottery_time.local_hour == 12) {
/*
<div class="acss-brho7t">
 <div class="acss-1bt3qa0" data-testid="reservation-mobile-footer">
  <div class="acss-1ic6cdh"><div class="acss-9iix5v">
    <span class="acss-140twzd"> <span class="acss-efuyk3">Total Due</span> </span>
    <span class="acss-x4fp6y" data-testid="reservation-mobile-total-due">$13.00</span>
  </div></div>
  <div class="acss-5ok49o">
   <button data-testid="reservation-mobile-back-btn" type="button" class="ant-btn css-ry7cab css-var-_r_3_ ant-btn-default ant-btn-color-default ant-btn-variant-outlined acss-kxblvm" disabled="" style="flex: 1 1 0%;">
    <span>Back</span>
   </button>

   <button data-testid="reservation-mobile-submit-btn" type="button" class="ant-btn css-ry7cab css-var-_r_3_ ant-btn-primary ant-btn-color-primary ant-btn-variant-solid acss-kxblvm" style="flex: 1 1 0%; min-width: 286px; pointer-events: none;">
    <div style="position: absolute; left: 0px; top: 0px;">
     <div class="ant-wave css-ry7cab wave-motion-appear wave-motion-appear-active wave-motion" style="left: -1px; top: -1px; width: 286px; height: 40px; border-radius: 8px; --ant-wave-color: rgb(0, 0, 0);"></div>
    </div>
    <span class="anticon acss-1joy8be" role="img">
     <svg xmlns="http://www.w3.org/2000/svg" width="1.5em" height="1.5em" viewBox="0 0 24 24" fill="transparent" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-loader-circle" aria-hidden="true"> <path d="M21 12a9 9 0 1 1-6.219-8.56"></path> </svg>
    </span>
   </button>

  </div>
 </div>
</div>
*/
    await expect(p.getByTestId('reservation-mobile-submit-btn').getByRole('img')).toHaveCount(0, {timeout: 120.0 * 1000}); // Wait 2mins to be safe. We've seen the lottery take 1min45s before → https://github.com/yuzisee/nixos-config/pull/22#issue-5021658007
    console.log('=== wait-for-lotteryA === ' + (await localtime_datenow(p, undefined)).local_isoString);
    await p.screenshot({ path: 'wait-for-lotteryA' + (new Date()).valueOf() + '.png', fullPage: true });
    if (await p.getByTestId('reservation-mobile-submit-btn').isVisible()) {
      await p.locator('body').first().ariaSnapshot().then(function(val) { console.warn("Still there? Did you lose the lottery?\r\n" + val); } );

      const mobile_reservation_dialog : Locator = p.getByTestId('reservation-create-overlay');
      if (await mobile_reservation_dialog.isVisible()) {
        console.warn(await mobile_reservation_dialog.first().evaluate(el => el.innerHTML));
      }
      const desktop_reservation_dialog : Locator = p.getByRole('dialog').filter({has: p.getByTestId('reservation-create-page')});
      if (await desktop_reservation_dialog.isVisible()) {
        console.warn(await desktop_reservation_dialog.first().evaluate(el => el.innerHTML));
      }

      await p.getByTestId('reservation-mobile-submit-btn').click();
      console.log("=== Does it still show a spinner if there's no lottery? ===");
      await p.screenshot({ path: 'wait-for-lotteryB' + (new Date()).valueOf() + '.png', fullPage: true });
      await expect(p.getByTestId('reservation-mobile-submit-btn').getByRole('img')).toHaveCount(0, {timeout: 5.0 * 1000});
      await p.locator('body').first().ariaSnapshot().then(function(val) { console.log(val); } );

      return false;
    }
    return true;

  }
  return false;

  // end wait_for_lottery
}

async function fill_out_form(p: Page, dbg_msg: string) : Promise<boolean> {

  // On mobile, we have:
  // main.cr-mobile-content
  //  div[data-area=online]
  //   div
  //    div
  //    div
  //     div
  //      (everything that's part of the page before the modal)
  //     div
  //      div // formerly [data-testid=reservation-create-overlay]
  //       div[data-area=online]
  //        div // formerly [data-testid=reservation-create-page]
  //         div // formerly [data-testid=reservation-create-page-inner]
  //         form // formerly [data-testid=reservation-form]
  //          div // formerly [data-testid=reservation-card]
  //           ...
  //           div.cr-reservation-section-date-time
  //           div.cr-reservation-section-date-time-controls
  //           div.cr-reservation-section-date-time-players
  //           div
  //             div[data-testid=reservation-section-disclosure]
  //           div
  //           div
  //            div
  //             div "Order Summary"
  //             ...
  //      div
  //       div // formerly [data-testid=reservation-mobile-footer]
  //        div
  //         div
  //          span
  //           span "Total Due"
  //          span "$16.0"
  //        div
  //         button[data-testid=reservation-mobile-back-btn]
  //         button[data-testid=reservation-mobile-submit-btn]

  // On desktop, we have:
  // div[role=dialog]
  //   div.ant-modal-header
  //     div.ant-modal-title
  //   div.ant-modal-body
  //     div
  //       div[data-testid=reservation-create-page]
  //         div[data-testid=reservation-create-page-inner]
  //           form[data-testid=reservation-form]
  //             div // formerly [data-testid="reservation-card]
  //               div.cr-reservation-section-date-time
  //               div.cr-reservation-section-date-time-controls
  //               div.cr-reservation-section-date-time-players
  //               div
  //                 div[data-testid=reservation-section-disclosure]
  //               div
  //               div
  //                div
  //                 div "Order Summary"
  //             ...
  //   div.ant-modal-footer
  //    div // formerly [data-testid=reservation-mobile-footer]
  //     div
  //      div
  //       span "Total Due"
  //       span "$16.0"
  //     div
  //      button[data-testid=reservation-mobile-back-btn]
  //      button[data-testid=reservation-mobile-submit-btn]

  let booking_form_el: Locator = p.locator('form > div > div.cr-reservation-section-date-time').locator('xpath=..').locator('xpath=..');
  try {
  await booking_form_el.getByText('Order Summary').waitFor({state: 'visible', timeout: 130 * 1000});
  } catch (e) {
    if (e instanceof errors.TimeoutError) {
      console.warn((await p.locator('body').innerHTML()) + "\r\n\r\nDid we 'reservation-create-page' or not??");
      await p.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );
      await p.screenshot({ path: 'reservation-create-page_' + (new Date()).valueOf() + '.png', fullPage: true });
    }
    throw e;
  }
  // console.log('Reservation card: READY? ' + (await booking_system_el.getAttribute('class')));
  // await booking_system_el.ariaSnapshot().then(function(val) { console.log(val); } );
  /*
- text: Monday 8:00 AM – 8:30 AM Recreational Play - Pickleball Pickleball Duration
- combobox: 30 minutes
- text: Players (1)
- table:
  - rowgroup:
    - row "# Name":
      - columnheader "#"
      - columnheader "Name"
  - rowgroup:
    - row "1 Firstname Lastname":
      - cell "1"
      - cell "Firstname Lastname"
- text: Court Reservations Payment is due upon check-in (at the ti ...
- button "View"
- checkbox "I agree to the terms above"
- text: Order Summary
   */
  console.log('Reservation card: containing form ' + (await booking_form_el.getAttribute('class')));
  // let booking_form_el: Locator = booking_system_el.locator('form').getByTestId('reservation-card');
  // console.log('Reservation card: order summary ' + (await booking_form_el.getAttribute('class')));


  let disclosure_agree_el: Locator = booking_form_el.getByTestId('reservation-section-disclosure');
  /*
  await disclosure_agree_el.waitFor( {state: 'visible'} );
  await expect(disclosure_agree_el).not.toBeChecked();
  await disclosure_agree_el.check();
  */
   // Ahhh... it's not a normal checkbox. It's a weird javascripty thing that renders an SVG checkbox
  let stupid_checkbox_el: Locator = disclosure_agree_el.getByRole('checkbox', {name: 'I agree to the terms above'});
  let initial_checked : string | null = (await stupid_checkbox_el.getAttribute('aria-checked'));
  if (initial_checked == 'false') {
    await stupid_checkbox_el.click();
    await expect(stupid_checkbox_el).toHaveAttribute('aria-checked', 'true');
  } else {
    const unexpected_checkmark: string = 'Really? It was already checked? ' + JSON.stringify(initial_checked);
    throw new Error(unexpected_checkmark);
  }


  let duration_combobox : Locator = booking_form_el.getByTestId('reservation-duration');
  await duration_combobox.getByRole('combobox').click();
  // Desktop:
  /*
- text: Monday 8:00 AM – 8:30 AM Recreational Play - Pickleball Pickleball Duration
- combobox [expanded]: 30 minutes
- listbox:
  - option "30 minutes" [selected]
  - option "1 hour"
  - option "1 hour & 30 minutes"
  - option "2 hours"
- text: Players (1)
- table:
  - rowgroup:
    - row "# Name":
      - columnheader "#"
      - columnheader "Name"
  - rowgroup:
    - row "1 Firstname Lastname":
      - cell "1"
      - cell "Firstname Lastname"
- text: Court Reservations Payment is due upon check-in (at the ti ...
- button "View"
- checkbox "I agree to the terms above" [checked]
- text: Order Summary
   */
  const desktop_duration : Locator = p.getByRole('listbox').getByRole('option', {name: DURATION_STR, exact: true});
  // await booking_form_el.ariaSnapshot().then(function(val) { console.log(val); } );
  // console.log('↑ BEFORE // AFTER ↓');
  // await p.waitForTimeout(2.5 * 1000.0);
  // await booking_form_el.ariaSnapshot().then(function(val) { console.log(val); } );

  // Mobile:
  const mobile_duration : Locator = p.getByRole('dialog', {name: 'Duration'}).getByRole('radio', {name: DURATION_STR, exact: true});
  /*
   <div class="ant-drawer-section" role="dialog" aria-labelledby="_r_p_" aria-modal="true" style="display: flex; flex-direction: column; height: auto; max-height: 70vh; background: var(--ant-color-bg-container);">
     <div class="ant-drawer-header" style="background: transparent; border-bottom-width: medium; border-bottom-style: none; border-bottom-color: currentcolor; padding: 4px; flex-shrink: 0;">
       <div class="ant-drawer-header-title">
         <div class="ant-drawer-title" id="_r_p_"><div class="ant-flex css-ry7cab css-var-_r_3_ ant-flex-align-center ant-flex-justify-flex-start" style="padding-block: 8px; flex-direction: row; justify-self: center; max-width: 100%; width: 100%; padding-inline-start: var(--ant-padding); padding-inline-end: 44px; font-size: 14px;">Duration</div></div>
       </div>
       <div class="ant-drawer-extra">
         <div class="ant-flex css-ry7cab css-var-_r_3_ ant-flex-align-center ant-flex-justify-flex-end" style="flex-direction: row; position: absolute; right: 4px; top: 4px; gap: 8px;">
	   <div class="acss-1d4vk4m ant-flex css-ry7cab css-var-_r_3_ ant-flex-align-center ant-flex-justify-center" role="button" tabindex="0" style="flex-direction: row; border-radius: 6px; height: 36px; width: 36px; flex: 0 0 auto;"><span class="anticon" role="img" style="pointer-events: none;"><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="transparent" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-x" aria-hidden="true"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg></span></div>
         </div>
       </div>
     </div>
     <div class="ant-drawer-body" style="background: transparent; padding-block: 0px; padding-inline: 0px; overflow: hidden; display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0px;">
      <div class="ant-flex css-viwxw0 css-var-_r_3_ ant-flex-align-stretch ant-flex-vertical" style="flex-direction: column; flex: 1 1 0%; min-height: 0px; overflow: auto; width: 100%;">
       <div class="ant-flex css-viwxw0 css-var-_r_3_ ant-flex-align-stretch ant-flex-vertical" style="flex-direction: column; margin-inline: auto; max-width: 100%; width: 100%; padding-block-end: var(--cr-safe-area-bottom, env(safe-area-inset-bottom, 0px));">
        <div>
	 <div class="ant-flex css-viwxw0 css-var-_r_3_ ant-flex-align-stretch ant-flex-vertical" data-drawer-list="true" role="radiogroup" style="flex-direction: column; width: 100%;">
	  <div aria-checked="false" class="acss-ln5bmu" data-drawer-row="true" data-list="check" role="radio" tabindex="0"><div class="ant-flex css-viwxw0 css-var-_r_3_ ant-flex-align-stretch ant-flex-vertical" style="flex-direction: column; flex: 1 1 0%; min-width: 0px; gap: 2px;"><span class="acss-16ihe9x" data-row-label="true">30 minutes</span></div></div>
	  <div aria-checked="true" class="acss-ln5bmu" data-drawer-row="true" data-list="check" role="radio" tabindex="0"><div class="ant-flex css-viwxw0 css-var-_r_3_ ant-flex-align-stretch ant-flex-vertical" style="flex-direction: column; flex: 1 1 0%; min-width: 0px; gap: 2px;"><span class="acss-16ihe9x" data-row-label="true">1 hour</span></div><span class="anticon" role="img" aria-hidden="true" data-row-side="true" style="color: var(--ant-color-text); flex-shrink: 0;"><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="transparent" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-check" aria-hidden="true"><path d="M20 6 9 17l-5-5"></path></svg></span></div>
	  <div aria-checked="false" class="acss-ln5bmu" data-drawer-row="true" data-list="check" role="radio" tabindex="0"><div class="ant-flex css-viwxw0 css-var-_r_3_ ant-flex-align-stretch ant-flex-vertical" style="flex-direction: column; flex: 1 1 0%; min-width: 0px; gap: 2px;"><span class="acss-16ihe9x" data-row-label="true">1 hour &amp; 30 minutes</span></div></div>
	  <div aria-checked="false" class="acss-ln5bmu" data-drawer-row="true" data-list="check" role="radio" tabindex="0"><div class="ant-flex css-viwxw0 css-var-_r_3_ ant-flex-align-stretch ant-flex-vertical" style="flex-direction: column; flex: 1 1 0%; min-width: 0px; gap: 2px;"><span class="acss-16ihe9x" data-row-label="true">2 hours</span></div></div>
         </div>
	</div>
       </div>
      </div>
     </div>
   </div>
   */

  console.log('Reservation card: choosing duration = ' + DURATION_STR);
  await desktop_duration.or(mobile_duration).click();
  console.log(await booking_form_el.textContent());
  console.log(':uarr All form fields (well, at least the ones that we will be setting here)');

  const mobile_scope : Locator = p.locator('main.cr-mobile-content');
  const desktop_footerscope : Locator = p.locator('div.ant-modal-footer');

  const booking_form_submit : Locator = (mobile_scope.or(desktop_footerscope)).getByTestId('reservation-mobile-submit-btn');
  const reservation_mobile_footer : Locator = booking_form_submit.locator('xpath=..').locator('xpath=..');

  const reservation_cost_summary: string | null = await reservation_mobile_footer.locator('> div:first-child').textContent();

  if (LAUNCH_MODE == 'prod') {
    console.log(
     '↳ ' + reservation_cost_summary + ' READY TO BOOK ' +
     (new Date().toISOString()) + ' UTC, ' + (await booking_form_submit.innerHTML()) + "\r\n\r\n" + dbg_msg
    );

    await booking_form_submit.click();
    await p.screenshot({ path: 'immediately-after-save' + (new Date()).valueOf() + '.png', fullPage: true });

// <div class="modal-header-container" data-testid="remove-or-withdraw-modal"><div class="modal-title"><span class="modal-title-span" data-testid="title">Book a reservation for 7/15/2026</span></div><div class="modal-title-buttons"><button type="reset" data-testid="close-btn-modal-header" class="btn btn-light " data-dismiss="modal">Close</button><button __playwright_target__="call@258" type="button" data-testid="save-btn" class="btn btn-primary btn-submit fn-btn-disabled d-inline-flex d-flex-inherit" onclick="" disabled="" oldtext="Save" style="padding: 0px; width: 100px; height: 41px; outline: rgb(0, 106, 177) solid 2px; background-color: rgba(111, 168, 220, 0.498);"><span style="opacity:0;width:0px;">-</span><span class="btn-active-spinner"></span></button></div></div>
// <div class="modal-title-buttons "><button type="reset" data-testid="Close" class="btn btn-light fn-reservation-create-close " data-dismiss="modal">Close</button><button data-testid="Save" type="button" class="btn btn-primary btn-submit fn-btn-disabled d-inline-flex d-flex-inherit" onclick="" disabled="" oldtext="Save" style="padding: 0px; width: 100px; height: 38px;"><span style="opacity:0;width:0px;">-</span><span class="btn-active-spinner"></span></button></div>
    /*
    console.log( await p.locator('div.modal-title-buttons').first().evaluate(el => el.innerHTML) );
    await p.locator('div.modal-title-buttons').first().ariaSnapshot().then(function(val) { console.log(val); } );
    console.log( ' ↕ ↕ ');
    console.log( ' ↕ ↕ ');
    await p.locator('div.modal-title-buttons').last().ariaSnapshot().then(function(val) { console.log(val); } );
    console.log( await p.locator('div.modal-title-buttons').last().evaluate(el => el.innerHTML) );
   */

  /*
    let saveButtonSpinners : Locator = p.locator('div.modal-title-buttons button span.btn-active-spinner');
    if ((await saveButtonSpinners.count()) > 0) {
      // [!CAUTION]
      // Apparently, `.isVisible()` and toBeHidden() etc. all consider a spinner hidden if it's DOM height & width are 0px
      // Hopefully, `.count()` and `toHaveCount()` will behave better.
      try {
        // WAIT FOR THE button to submit...
        await expect(saveButtonSpinners).toHaveCount(0, {timeout: 20 * 1000});
      } catch (pw_error) {
		console.log('');
		console.log(' % % % ');
		console.log('');
         // console.dir(pw_error, {showHidden: true, depth: 3})
		await p.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );
		console.log('');
		console.log('↓ But the spinner is still there after 20s? ↑');
		console.log('');
        await p.screenshot({ path: 'lottery-state-unknown' + (new Date()).valueOf() + '.png', fullPage: true });
		console.log( await p.locator('div.modal-title-buttons').last().evaluate(el => el.innerHTML) );
		console.log('');
		console.log('↑ If you are in the lottery, there will still be a spinner FYI.');
		console.log(' % % % ');
		console.log('::group::');
		console.log( await booking_form_el.first().evaluate(el => el.innerHTML) );
		console.log('::::endgroup::')
		console.log(' % % % ');
                console.log('No problem, the next part will wait for the lottery to finish if the lottery is running anyways… ↓');
      }
    } else {
      console.log('No spinner appeared... Did we click the [Save] button? How long does it normally take for the spinner to appear?');
    }

   */
    // IF the lottery is running, we need to keep the window open long enough to participate in it fully.
    if (await wait_for_lottery(p)) {
      console.log('Lottery done? It is now ' + (await localtime_datenow(p, undefined)).local_isoString);
    } else {
      console.log('No lottery needed?');
    }

    // let confirmation_popup : Locator = p.getByRole('alert').getByText('Reservation Confirmed');

   /*
    let weird_lottery_confirmation_message : Locator = p.getByRole('dialog').getByText('You have been assigned to Pickleball').and(
      p.getByRole('dialog').getByText('being no longer available')
    );

    // <div aria-labelledby="swal2-title" aria-describedby="swal2-html-container" class="swal2-popup swal2-modal swal2-icon-error swal2-show" tabindex="-1" role="dialog" aria-live="assertive" aria-modal="true" style="display: grid;"><button type="button" class="swal2-close" aria-label="Close this dialog" style="display: none;">×</button><ul class="swal2-progress-steps" style="display: none;"></ul><div class="swal2-icon swal2-error swal2-icon-show" style="display: flex;"><span class="swal2-x-mark">
    // <h2 class="swal2-title" id="swal2-title" style="display: block;">&#xFEFF;&#xFEFF;Reservation Notice</h2>
    // <div class="swal2-html-container" id="swal2-html-container" style="display: block;">Sorry, no available courts for the time requested.</div>
    let failure_popup : Locator = p.getByRole('dialog', { name: 'Reservation Notice', exact: false });

    // https://github.com/microsoft/playwright/blob/bfd1ec67a923589fd3b6ff30a6bcceba87ceaf96/packages/playwright/src/common/config.ts#L40
    await confirmation_popup.or(weird_lottery_confirmation_message).or(failure_popup).waitFor({state: 'visible', timeout: 30000});

    if (await failure_popup.isVisible()) {
      await failure_popup.getByRole('button', { name: 'OK' }).click();
      console.log('Sorry, no available courts for the time requested.');
      return false;
    } else if (await weird_lottery_confirmation_message.isVisible()) {
      console.log("I think that's it. Did the booking succeed?");
      return true;
    } else {
      await expect(confirmation_popup).toHaveText('Reservation Confirmed');
      console.log('SUCCESS at ' + (await localtime_datenow(p, undefined)).local_isoString);
      return true;
    }
   */
    return true; // TODO(from joseph): Detect whether booking succeeded or failed.
  } else {
    // INVARIANT: I guess `LAUNCH_MODE == 'dev'`
    console.log(
     '↳ ' + reservation_cost_summary + ' READY TO BOOK ' +
     (await booking_form_submit.first().ariaSnapshot())
    );

    await p.screenshot({ path: 'ready.png', fullPage: true });

    return true;
  }

// end fill_out_form
}

// "safe" version of .`valueOf` in the sense that we avoid daylight savings issues and/or midnight rollover issues.
async function n_days_in_future_valueOf_safe(p: Page) : Promise<number> {
  const local_scriptstart : SerializedDate = await localtime_datenow(p, undefined);
  const localnoon : string = local_scriptstart.local_isoString.split('T')[0] + 'T12:00:00Z'; // use "noon UTC" to avoid Daylight Savings problems when all we want to do is calculate a date (not a time)
  let n_days_from_script_launch : number = LOOK_N_DAYS_IN_FUTURE;
  if ((local_scriptstart.local_hour > 12) && (LAUNCH_MODE == 'prod')) {
    // I suppose you're queuing up the night before, in order to run with `--ui` or something
    n_days_from_script_launch = LOOK_N_DAYS_IN_FUTURE + 1;
  }
  return (new Date(localnoon)).valueOf() + n_days_from_script_launch * 24 * 60 * 60 * 1000;
}

function halfHourAfter(reserve_str: string): string {
  const [timestr, am_pm] = reserve_str.split(' ');
  const [hourstr, minstr] = timestr!.split(':');
  // const next_hourstr: string = (parseInt(hourstr) + 1).toString().padStart(2, '0');
  const next_hourstr: string = (parseInt(hourstr!) + 1).toString();
  // [!TIP]
  // As far as I can tell, the `data-testid="reserveBtn" data-time="..."` are not zero padded

  if ( minstr == '00') {
    return hourstr + ':30 ' + am_pm;
  } else {
    if ( hourstr == '11') {
      return '12:00 PM'; // 11:30 PM is excluded above already so must have been 11:30 AM, which has 12:00 PM next
    } else if (hourstr == '12') {
      return '1:00 ' + am_pm; // 12:30 AM has 1:00 AM next, and 12:30 PM has 1:00 PM next
    } else {
      return next_hourstr + ':00 ' + am_pm;
    }
  }
}

// There is a [Reserve] button for every half hour, but the point of this script is to try and get a full hour as early as we can.
// This helper function here will narrow down the options to only the [Reserve] buttons that still have a full hour available.
// The returned results will be chronological, EXCEPT the values of `favouriteTimes` will be at the very front, if any of them are available for their full hour
function topPriorityFullHourReservable(halfHourTimes: Array<string>, favouriteTimes: string[]): Array<string> {
  var result: Array<string> = [];
  var alreadyTimes: Set<string> = new Set();
  var reserveTimesLookup: Set<string> = new Set(halfHourTimes);
  for (let datatime_str of [...favouriteTimes, ...halfHourTimes]) {
    if (datatime_str != '11:30 PM') {
      // [!TIP]
      // `reserveTimesLookup.has(datatime_str)` should already be true, unless we're checking one of `favouriteTimes`
      if (reserveTimesLookup.has(datatime_str) && reserveTimesLookup.has(halfHourAfter(datatime_str))) {
        // Both `datatime_str` and `halfHourAfter` are bookable! That means...
        if (!alreadyTimes.has(datatime_str)) {
          alreadyTimes.add(datatime_str);
          result.push(datatime_str);
        }
        // ... `datatime_str` will let you book a full hour
      }
    }

    // end datatime_str
  }
  return result;
}

interface QuickMonth {
  long_month: string;
  short_month: string;
}

async function login_username_password(p: Page, u_str: string, p_str: string) : Promise<boolean> {
  console.log('>>> BEGIN login_username_password');
  // await page.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );
/*
- img
- text: Log In to Access Your Account Don't have an account? Create Account Email
- textbox "Enter Your Email"
- text: Password
- textbox "Enter Your Password"
- img "eye"
- checkbox "Remember Me"
- text: Remember Me Forgot Password?
- button "Continue"
- separator: or
- button "Request a Code"
- button "Continue with Google":
  - img
  - text: Continue with Google
...
 */
  if (
    (await locator_visible(p.getByText('log in to access your account'), 9000)) // It really takes a LONG time for some reason. Maybe it's loading the entire React single-page-app...?
  ) {
/*
<div class="w-100 ant-flex css-2vbf92 ant-flex-align-stretch ant-flex-vertical" style="gap: 16px;">
 <div class="w-100 ant-flex css-2vbf92 ant-flex-align-stretch ant-flex-vertical" style="gap: 8px;">
   <label for="email" class="acss-yv1n5d">Email</label>
   <div class="ant-flex css-2vbf92 ant-flex-align-stretch ant-flex-vertical" style="gap: 4px;">
      <input autocomplete="off" name="email" autocapitalize="words" autocorrect="off" spellcheck="false" placeholder="Enter Your Email" type="text" class="ant-input css-2vbf92 ant-input-outlined acss-182ard6" value="">
   </div>
 </div>
 <div class="w-100 ant-flex css-2vbf92 ant-flex-align-stretch ant-flex-vertical" style="gap: 8px;">
   <div class="w-100 ant-flex css-2vbf92 ant-flex-align-stretch ant-flex-vertical" style="gap: 8px;">
      <label for="password" class="acss-yv1n5d">Password</label>
      <div class="ant-flex css-2vbf92 ant-flex-align-stretch ant-flex-vertical" style="gap: 4px;">
         <span class="ant-input-affix-wrapper css-2vbf92 ant-input-outlined ant-input-password acss-182ard6">
            <input autocomplete="off" type="password" name="password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Enter Your Password" class="ant-input css-2vbf92">
            <span class="ant-input-suffix">
               <span role="img" aria-label="eye" tabindex="-1" class="anticon anticon-eye ant-input-password-icon" style="font-size: 16px;">
               <svg viewBox="64 64 896 896" focusable="false" data-icon="eye" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path d="M942.2 486.2C847.4 286.5 704.1 186 512 186c-192.2 0-335.4 100.5-430.2 300.3a60.3 60.3 0 000 51.5C176.6 737.5 319.9 838 512 838c192.2 0 335.4-100.5 430.2-300.3 7.7-16.2 7.7-35 0-51.5zM512 766c-161.3 0-279.4-81.8-362.7-254C232.6 339.8 350.7 258 512 258c161.3 0 279.4 81.8 362.7 254C791.5 684.2 673.4 766 512 766zm-4-430c-97.2 0-176 78.8-176 176s78.8 176 176 176 176-78.8 176-176-78.8-176-176-176zm0 288c-61.9 0-112-50.1-112-112s50.1-112 112-112 112 50.1 112 112-50.1 112-112 112z"></path></svg>
               </span>
            </span>
         </span>
      </div>
   </div>
   <div class="w-100 ant-flex css-2vbf92 ant-flex-align-center ant-flex-justify-space-between">
      <label class="ant-checkbox-wrapper css-2vbf92" style="font-weight: 400;">
         <span class="ant-checkbox ant-wave-target css-2vbf92"><input class="ant-checkbox-input" type="checkbox" value="on">
            <span class="ant-checkbox-inner"></span>
         </span>
         <span class="ant-checkbox-label">Remember Me</span>
      </label>
      <a class="ant-typography css-2vbf92" style="padding: 5px 0px; font-size: 14px;">
         <b style="color: rgb(22, 119, 255); font-weight: 600;">Forgot Password?</b>
      </a>
   </div>
 </div>
</div>
 */
    let username_el: Locator = p.getByPlaceholder('Enter Your Email', {exact: true});
    if (await locator_visible(username_el, 300)) {
      let passwd_el: Locator = p.getByPlaceholder('password');
      if (await locator_visible(passwd_el, 300)) {
        console.log('Not logged in, need to login');

        await p.screenshot({ path: 'login-ready_' + u_str.substring(0, 1) + '.png', fullPage: true });
        await p.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );

        // Click the get started link.
        await username_el.fill(u_str!);
        await passwd_el.fill(p_str!);

        console.log('Username and password IN');
	await p.getByRole('button', { name: 'Continue', exact: true }).click();
        console.log('Username and password SUBMITTED');
	await expect(p.getByTestId('warning-message-block')).not.toBeVisible();
        console.log('No warning, probably good?');
	await expect(p.getByText('The username or password is incorrect')).not.toBeVisible();
        console.log('Nobody is saying the username or password is wrong. So far so good.');

        return true;
      }
    }
  }
  return false;
}

async function login_but_also_report_waiver_expiry(p: Page, u_str: string, p_str: string, expected_destination_ok_locator: Locator, all_bookings_out : string[]) : Promise<boolean> {

  // If you're already logged out, it will take you to the login page.
  // If you're logged in, it will log you out (which takes you to the login page)
  await p.goto('https://app.courtreserve.com/Online/Account/LogOut/13233');

  await login_username_password(p, u_str, p_str);

  if (await locator_visible(expected_destination_ok_locator, 6000)) {
    // await p.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );
    console.log('Login OK? ' + u_str.substring(0, 1) + '…');
    return true;
  } else {

    let waiver_title : boolean = await p.getByText('REVIEW PARTICIPANT LIABILITY WAIVER').isVisible();
    let waiver_checkbox : boolean = await p.getByText('I have carefully read, fully understand, and accept all the provisions and terms as stated').isVisible();

    if (waiver_title || waiver_checkbox) {
    /*
- text: VIEW & REVIEW PARTICIPANT LIABILITY WAIVER AND HOLD HARMLESS AGREEMENT AND ASSUMPTION OF THE RISK
- list:
  - checkbox "I have carefully read, fully understand, and accept all the provisions and terms as stated."
  - text:  I have carefully read, fully understand, and accept all the provisions and terms as stated. CLICK TO SIGN
           */
            all_bookings_out.push('WAIVER HAS EXPIRED??');
/*
            let waiver_user_el_by_id : Locator = p.locator('input#SigningMemberFullName')
            let waiver_user_el_by_name : Locator =  p.locator('input[name=SigningMemberFullName]');
            if ((await waiver_user_el_by_id.count()) == 1) {
              all_bookings_out.push(await waiver_user_el_by_id.getAttribute('value'));
            }
            if ((await waiver_user_el_by_name.count()) == 1) {
              all_bookings_out.push(await waiver_user_el_by_name.getAttribute('value'));
            }
*/

      let waiver_needed: string[] = await p.locator('form#disclosures-form').allInnerTexts();
      // console.log(await p.content()); // innerHTML
      all_bookings_out.push(...waiver_needed);

/*
<div class="outer-container " id="membership-details-page">

<form action="/Online/Disclosures/Pending/13233" data-ajax="true" data-ajax-begin="disableButtonsByClass('submit-btn')" data-ajax-method="POST" data-ajax-success="successfullySignDisclosures(data,this)" id="disclosures-form" method="post" novalidate="novalidate">        <input id="SigningMemberFullName" name="SigningMemberFullName" type="hidden" value="Firstname Lastname">
        <div class="outer-inner-container">
            <div class="container">
                <div class="page-inner">
                            <div class="row membership-one-item">
                                <div class="modal-body fn-autoheight" id="disclosures-form-container">

<input data-val="true" data-val-number="The field OrganizationId must be a number." id="OrganizationId" name="OrganizationId" type="hidden" value="13233">
<input data-val="true" data-val-number="The field EventId must be a number." id="EventId" name="EventId" type="hidden" value="">
<input id="LogInMemberIsAllowedToSign" name="LogInMemberIsAllowedToSign" type="hidden" value="True">
<input data-val="true" data-val-number="The field ReservationId must be a number." id="ReservationId" name="ReservationId" type="hidden" value="">
<input id="ReturnUrl" name="ReturnUrl" type="hidden" value="/Online/Portal/Index/13233">
<input id="InitialScope" name="InitialScope" type="hidden" value="Login">


<div class="d-grid form-container membership-list-item">
    <div class="ef_post style2 mt30-smd mb-0 mt-0" style="padding: 10px;">
        <div class="details job-flex-inner d-flex" style="flex-direction: column; flex-wrap: wrap; justify-content: flex-end;">

            <span class="">
                <span style="padding-bottom:;display:">
<input id="Members_0__MemberFullName" name="Members[0].MemberFullName" type="hidden" value="Firstname Lastname"><input id="Members_0__IsAllowedToSign" name="Members[0].IsAllowedToSign" type="hidden" value="True"><input data-val="true" data-val-number="The field OrganizationMemberId must be a number." id="Members_0__OrganizationMemberId" name="Members[0].OrganizationMemberId" type="hidden" value="11227542">                        <div class="job_locate main-title-row" id="11227542_section">
                            <p class="m-auto bold">Firstname Lastname</p>
                        </div>
<input id="Members_0__Disclosures_0__Name" name="Members[0].Disclosures[0].Name" type="hidden" value="Participant Liability Waiver and Hold Harmless Agreement and Assumption of the Risk"><input id="Members_0__Disclosures_0__ContentType" name="Members[0].Disclosures[0].ContentType" type="hidden" value="TypedContent"><input id="Members_0__Disclosures_0__DisclosureText" name="Members[0].Disclosures[0].DisclosureText" type="hidden" value="&lt;p class=&quot;p1&quot; style=&quot;margin-bottom:0px;font-variant-numeric:normal;font-variant-east-asian:normal;font-variant-alternates:normal;font-kerning:auto;font-optical-sizing:auto;font-feature-settings:normal;font-variation-settings:normal;font-variant-position:normal;font-size:13px;line-height:normal;&quot;&gt;&amp;nbsp;&lt;/p&gt;&lt;p dir=&quot;ltr&quot; style=&quot;line-height:1.38;margin-top:12pt;margin-bottom:12pt;&quot; id=&quot;docs-internal-guid-e57ce6ea-7fff-2740-995c-1f957437e401&quot;&gt;&lt;span style=&quot;font-size:11pt;font-weight:700;font-variant:normal;vertical-align:baseline;white-space:pre-wrap;&quot;&gt;Please read this Waiver, Release, and Assumption of Risk carefully before signing.&lt;/span&gt;&lt;/p&gt;&lt;p dir=&quot;ltr&quot; style=&quot;line-height:1.38;margin-top:12pt;margin-bottom:12pt;&quot;&gt;&lt;span style=&quot;font-size:10pt;font-variant:normal;vertical-align:baseline;white-space:pre-wrap;&quot;&gt;I understand that participation in this activity is voluntary. By signing this waiver, I certify that I and/or my child (or minor in my care) am physically fit and able to participate.&lt;/span&gt;&lt;/p&gt;&lt;p dir=&quot;ltr&quot; style=&quot;line-height:1.38;margin-top:12pt;margin-bottom:12pt;&quot;&gt;&lt;span style=&quot;font-size:10pt;font-variant:normal;vertical-align:baseline;white-space:pre-wrap;&quot;&gt;On behalf of myself and/or as the parent or legal guardian of the minor participant, I agree to indemnify, defend, and hold harmless Lifetime Activities LLC and Lifetime Activities Sunnyvale LLC (collectively known as &amp;ldquo;Lifetime&amp;rdquo;) and the City of Sunnyvale, including their respective officers, employees, agents, and representatives, from and against any and all claims, demands, causes of action, damages, losses, liabilities, or expenses. I hereby waive, release, and discharge Lifetime and the City of Sunnyvale from any and all claims for injury, illness, disability, death, loss, or damage of any kind, whether known or unknown, that I or the minor may suffer arising out of or related in any way to participation in this class or activity, including claims arising from the negligence or carelessness of the released parties. I understand that participation involves inherent risks, including the risk of serious injury or death. Knowing these risks, I voluntarily assume full responsibility for any such risks on behalf of myself and/or the minor participant. This waiver and release shall be binding upon my/our heirs, executors, administrators, and assigns.&lt;/span&gt;&lt;/p&gt;&lt;p dir=&quot;ltr&quot; style=&quot;line-height:1.38;margin-top:12pt;margin-bottom:12pt;&quot;&gt;&lt;span style=&quot;font-size:10pt;font-variant:normal;vertical-align:baseline;white-space:pre-wrap;&quot;&gt;I acknowledge the contagious nature of COVID-19 and voluntarily assume the risk that I and/or my child(ren) may be exposed to or infected by COVID-19 while attending Lifetime programs or venues. I understand that such exposure may result in personal injury, illness, permanent disability, or death. I further understand that the risk of exposure may result from the actions, omissions, or negligence of myself and others, including Lifetime employees, volunteers, participants, and their families.&lt;/span&gt;&lt;/p&gt;&lt;p dir=&quot;ltr&quot; style=&quot;line-height:1.38;margin-top:12pt;margin-bottom:12pt;&quot;&gt;&lt;span style=&quot;font-size:10pt;font-variant:normal;vertical-align:baseline;white-space:pre-wrap;&quot;&gt;I grant Lifetime permission to photograph and/or record video of me and/or the registered minor participant and to use, reproduce, edit, publish, distribute, and display such images or recordings for lawful promotional purposes, including but not limited to newsletters, brochures, advertisements, websites, social media, press materials, and other print or digital communications.&lt;/span&gt;&lt;/p&gt;&lt;p dir=&quot;ltr&quot; style=&quot;line-height:1.38;margin-top:12pt;margin-bottom:12pt;&quot;&gt;&lt;span style=&quot;font-size:10pt;font-variant:normal;vertical-align:baseline;white-space:pre-wrap;&quot;&gt;I understand that no compensation will be provided for such use and that this authorization shall remain in effect indefinitely unless revoked by me in writing. I waive any right to inspect or approve the final materials in which my or the minor&amp;rsquo;s likeness appears.&lt;/span&gt;&lt;/p&gt;&lt;p dir=&quot;ltr&quot; style=&quot;line-height:1.38;margin-top:12pt;margin-bottom:12pt;&quot;&gt;&lt;span style=&quot;font-size:10pt;font-variant:normal;vertical-align:baseline;white-space:pre-wrap;&quot;&gt;I acknowledge that I have read this waiver and understand that important legal rights are being waived.&lt;/span&gt;&lt;/p&gt;&lt;p dir=&quot;ltr&quot; style=&quot;line-height:1.38;margin-top:0pt;margin-bottom:0pt;&quot;&gt;&lt;span style=&quot;font-size:10pt;font-variant:normal;vertical-align:baseline;white-space:pre-wrap;&quot;&gt;I further acknowledge that I have read and understand and will be subject to the &lt;/span&gt;&lt;a href=&quot;https://www.lifetimeactivities.com/policies-refunds/&quot; style=&quot;text-decoration:none;&quot;&gt;&lt;span style=&quot;font-size:10pt;font-variant:normal;text-decoration:underline;text-decoration-skip-ink:none;vertical-align:baseline;white-space:pre-wrap;&quot;&gt;registration, withdrawal and refund policies&lt;/span&gt;&lt;/a&gt;&lt;span style=&quot;font-size:10pt;font-variant:normal;vertical-align:baseline;white-space:pre-wrap;&quot;&gt; as stated on the Lifetime Activities website.&lt;/span&gt;&lt;/p&gt;&lt;p class=&quot;p1&quot; style=&quot;margin-bottom:0px;font-variant-numeric:normal;font-variant-east-asian:normal;font-variant-alternates:normal;font-kerning:auto;font-optical-sizing:auto;font-feature-settings:normal;font-variation-settings:normal;font-variant-position:normal;font-size:13px;line-height:normal;&quot;&gt;&amp;nbsp;&lt;/p&gt;"><input id="Members_0__Disclosures_0__FileGuid" name="Members[0].Disclosures[0].FileGuid" type="hidden" value=""><input id="Members_0__Disclosures_0__FileName" name="Members[0].Disclosures[0].FileName" type="hidden" value=""><input id="Members_0__Disclosures_0__RuleInstructions" name="Members[0].Disclosures[0].RuleInstructions" type="hidden" value=""><input data-val="true" data-val-number="The field Id must be a number." id="Members_0__Disclosures_0__Id" name="Members[0].Disclosures[0].Id" type="hidden" value="42136"><input id="Members_0__Disclosures_0__ReadAgreementMessage" name="Members[0].Disclosures[0].ReadAgreementMessage" type="hidden" value="I have carefully read, fully understand, and accept all the provisions and terms as stated."><input data-val="true" data-val-number="The field RequiredEventId must be a number." id="Members_0__Disclosures_0__RequiredEventId" name="Members[0].Disclosures[0].RequiredEventId" type="hidden" value=""><input class="signed-data-url" id="signature_data_url_00" name="Members[0].Disclosures[0].SignatureDataUrl" type="hidden" value="">                            <span class="fn-autoheight">

<script src="https://raw.githubusercontent.com/davidjbradshaw/iframe-resizer/master/js/iframeResizer.min.js"></script>

<input type="hidden" name="Org_CurrentDateTime" id="Org_CurrentDateTime" value="8/24/2026 2:03 AM">

<div class="disclosure-membership-container signature-not-valid-container pointer" id="signature_00_container">
        <!--<p style="font-size: 1.4rem;">-->
        <!--<span style="font-size: 1rem;" class="color-org">
            <img src="/Content/images/icons/signature_24.png" style="height: 22px; vertical-align: sub; "/>
        </span>
        Participant Liability Waiver and Hold Harmless Agreement and Assumption of the Risk
        </p>-->
        <a data-zindex="1000000" onclick="displayDisclosureDetails(42136, $(this))" class="a-modal btn btn-secondary btn-medium auto-height btn-details-page">
            <span class="d-flex">
                <img src="/Content/images/icons/signature_white_32.png" style="height: 22px; max-width: 40px; margin: auto;">
                <span class="white-space">
                    &nbsp; VIEW &amp; REVIEW PARTICIPANT LIABILITY WAIVER AND HOLD HARMLESS AGREEMENT AND ASSUMPTION OF THE RISK
                </span>
            </span>
        </a>


    <ul>



                <div style="position: relative" class="mt10 rowCheckbox">
<input data-role="checkbox" id="Members_0__Disclosures_0__AcceptAgreement" name="Members[0].Disclosures[0].AcceptAgreement" type="checkbox" value="true" class="k-checkbox k-checkbox-md k-rounded-md"><span class="check-box-helper "></span><label for="Members_0__Disclosures_0__AcceptAgreement" class="k-checkbox-label">I have carefully read, fully understand, and accept all the provisions and terms as stated.</label><input name="Members[0].Disclosures[0].AcceptAgreement" type="hidden" value="false"><script>
	kendo.syncReady(function(){jQuery("#Members_0__Disclosures_0__AcceptAgreement").kendoCheckBox({"label":"I have carefully read, fully understand, and accept all the provisions and terms as stated."});});
</script>                </div>
            <div>
                <div class="click-to-signup-container" data-zindex="1000000" id="click-to-signup-container_00" onclick="openSignatureModal('00', '42136', $(this))">
                    <span>CLICK TO SIGN</span>
                </div>
                <div class="hide signature-canvas-container" id="signature-canvas_00_container">
                    <div class="preview-signature-container" data-zindex="1000000" onclick="openSignatureModal('00', '42136', $(this))">
                        <img id="imported_signup_00_image">
                    </div>

                    <div id="signature_00_stamp" class="signature-stamp-container">
                        <div>
                            <label for="Disclosures_00_SignedOn">Date Signed</label>

                            <div class="d-block signature-stamp-time text-muted">

                            </div>
                        </div>

                        <div class="block sign-member-details hide">
                            <label>Signed By</label>
                            <div class="d-block text-muted sign-member-details-value">

                            </div>
                        </div>
                    </div>
                </div>
            </div>
    </ul>
</div>
                            </span>

                </span>
            </span>

            <div class="membership-list-item-button-container " style="padding-bottom: ; ">
                    <a onclick="saveSignedDisclosures()" class="btn btn-lg btn-block btn-org btn-submit btn-details-page" style="">
                            <span>SAVE SIGNATURE</span>

                    </a>
            </div>
        </div>
    </div>
</div>

*/
      console.log('We got sent to the waiver signature page. Human intervention required, ' + u_str.substring(0, 1) + '…');
      return true;
    } else {

      await p.screenshot({ path: 'login-failed.png', fullPage: true });
      await p.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );
      return false;
    }

  }

} // end login_but_also_report_waiver_expiry

interface InterpretExistingBooking {
  raw_text_lines: string[];
  raw_ariasnapshot: string;
  raw_innerhtml: string;
  booking_person_fullname: string;
  booking_day_desc: string;
  booking_time_desc: string;
}
// e.g.
// """
// Tue, Sep 29th, 8:30 PM - 9:30 PM
// FIRSTNAME LASTNAME
// Pickleball
// """
function interpret_existing_booking(given_innertext : string, given_ariasnapshot : string, given_innerhtml : string) : InterpretExistingBooking {
  const separate_lines : string[] = given_innertext.split(/\r?\n/);
  const booking_desc : string = separate_lines[0] ?? '';

  return {
    raw_text_lines: separate_lines,
    raw_ariasnapshot: given_ariasnapshot,
    raw_innerhtml: given_innerhtml,
    booking_person_fullname: separate_lines[1] ?? '???',
    booking_day_desc: booking_desc.substring(0, booking_desc.lastIndexOf(',')),
    booking_time_desc: booking_desc.split(',').pop()?.trim() ?? "<unknown>"
  };
}

function suggest_autocancel(current_bookings: Map<number, InterpretExistingBooking[]>) : string {
  let retval_instructions : string = '';

  let booked_times_so_far: Set<string> = new Set();
  for (const one_user_bookings of [...current_bookings.values()].reverse()) {
    for (const b_dat of one_user_bookings) {
      const booked_date_and_time : string = b_dat.booking_day_desc + ' @ ' + b_dat.booking_time_desc;
      if (booked_times_so_far.has(booked_date_and_time)) {
        retval_instructions += ' …already have another ' + booked_date_and_time + ' so should we cancel the ' + b_dat.booking_person_fullname + ' one? ';
      } else {
        booked_times_so_far.add(booked_date_and_time);
      }
    }
  }

  return retval_instructions;
}

// Overall strategy:
// ================
// PHASE 1: make sure you are logged in
// Phase 3: Open the "Pickleball Reservations" page
// Phase 4: Sleep the thread (up to ~23hrs) until we get very very close to noon
// Phase 5: Quickly refresh the page until the date we want becomes visible, and then book!
test('try booking pickleball', async ({ page }) => {
  var start_url: string = '';
  var ready_u : string | undefined = undefined;
  var ready_p : string | null = null;
  if (LAUNCH_MODE == 'prod') {
    if(process.env['U']) {
      if(process.env['P']) {
        start_url = HOME_URL;
        ready_u = process.env['U']
        ready_p = process.env['P']
      }
    }
  } else {
    if(process.env['DEV_U']) {
      if(process.env['DEV_P']) {
        start_url = HOME_URL;
        ready_u = process.env['DEV_U']
        ready_p = process.env['DEV_P']
      }
    }
  }

  // await expect(start_url).notToBe('');
  if (start_url == '') {
    throw new Error('Please set U and P (or DEV_U and DEV_P) environment variables, so we have some kind of login credentials');
  }

  var overrideAmPm: 'AM' | 'PM';
  if(process.env['OVERRIDE_AMPM'] == 'AM' || process.env['OVERRIDE_AMPM'] == 'PM') {
    overrideAmPm = process.env['OVERRIDE_AMPM'];
  } else {
    throw new Error('If you are going to OVERRIDE_AMPM it has to be either "AM" or "PM", and not ' + JSON.stringify(process.env['OVERRIDE_AMPM']));
  }

  // Suppose we want to launch this around 11:57am, and will leave it running at least until 12:03pm to be safe...
  // test.setTimeout(6 * 60 * 1000);
  // Okay, now that we have the sleep, we can run this at like 9am so allow the test to run ~3hrs
  // test.setTimeout(3 * 60 * 60 * 1000);
  test.setTimeout(24 * 60 * 60 * 1000); // because `sleep_until_noon` could go all the way until the next day
  // The default timeout is only 30s
  // https://playwright.dev/docs/test-timeouts

  // TODO(from joseph): If we use more than just chromium in the future...
  // ```
  // if (browser.browserType().name() == "chromium") {
  // ```
    //await page.route('**/*.woff2', async function (r) {
    //  await r.fulfill( { status: 200, contentType: 'font/woff2', body: Buffer.from('') } );
    //});
    await (await page.context().newCDPSession(page)).send('Network.setBlockedURLs', { urls: ['*.woff2'] });
    // ^^^ We get too many
    //   "The resource https://app.courtreserve.com/Content/memberportal/lib/font-awesome/webfonts/fa-*.woff2 was preloaded using link preload but not used within a few seconds from the window's load event. Please make sure it has an appropriate `as` value and it is preloaded intentionally."
    // warnings in the console, so if it all works without these extra fonts (and it might even run faster), let's skip these downloads altogether.
  // }


  await page.goto(start_url);

  // ====================================
  // PHASE 1: make sure you are logged in
  // ====================================

  let need_login_btn: Locator = page.getByTestId('header-login-btn'); // locator('header[data-testid="portal-header"]').getByRole('link', {name: 'Log In', exact: true});
  if (await locator_visible(need_login_btn, 17000)) { // Ever since they switched to ShellSkeleton or ant-skeleton or something, it got slower. Used to be 2000ms
    await need_login_btn.click();
    console.log('Sometimes this step can hang. Is it waiting for the click to resolve, or is it waiting for the URL to load?');
    await page.waitForURL('**/Online/Account/Login/**'); // by default, waitForURL does not timeout... https://playwright.dev/docs/test-timeouts#advanced-low-level-timeouts
    // e.g. https://app.courtreserve.com/Online/Account/Login/13233
  }

  await login_username_password(page, ready_u!, ready_p!);

  const expected_login_success_url : URL = new URL(start_url); // because some redirects aren't allowed and instead you get sent to /Online/Portal/Index/...?isLoginRedirect=true
  console.log('Where are we going next? If the next step to ' + start_url + ' takes more than 15s maybe we got redirected? Did your waiver expire???');
  try {
    await page.waitForURL(
      (p_url) => (p_url.origin === expected_login_success_url.origin) && ((p_url.pathname === expected_login_success_url.pathname) || (p_url.searchParams.get('isLoginRedirect')?.toLowerCase() == 'true'))
      ,
      {timeout: 15 * 1000}
    );
    // await page.waitForURL(start_url + '*', {timeout: 15 * 1000});
    console.log('Ok, it seems we are logged in! ' + page.url());
  } catch (e) {
    if (e instanceof errors.TimeoutError) {
      console.log("We didn't make it to → " + start_url + ' nor even isLoginRedirect … so I guess we got redirected? Did login fail? ... ' + page.url());
    } else {
      throw e;
    }
  }

  if (page.url() === start_url) {
    console.log('We are on the correct page after login. Proceed!');
  } else {
    // Maybe we can force it now that we are logged in??
    await page.goto(start_url);
    // TODO(from joseph): Is there a way to go straight to 'https://app.courtreserve.com/Online/Reservations/Bookings/13233?sId=16984' (it doesn't redirect properly if you aren't yet logged in...)
  }

  console.log("Alright, let's book a slot " + page.url());

  // ========
  // Phase 3: Jump to "Pickleball Reservations"
  // ========

  // await page.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );

  const N_DAYS_IN_FUTURE : Date = new Date(await n_days_in_future_valueOf_safe(page));
  const TARGET_MONTH: QuickMonth = {
    /*
    long_month: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][N_DAYS_IN_FUTURE.getMonth()],
    short_month: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][N_DAYS_IN_FUTURE.getMonth()]
    */
    long_month: N_DAYS_IN_FUTURE.toLocaleString('en-US', { month: 'long' }),
    short_month: N_DAYS_IN_FUTURE.toLocaleString('en-US', { month: 'short' })
  };
  const TARGET_DAY: number = N_DAYS_IN_FUTURE.getDate(); // e.g. 28;

  // ========
  // Phase 4: Sleep the thread (up to ~23hrs) until we get very very close to noon
  // ========


  if (LAUNCH_MODE == 'prod') {
    // At 1024px width and smaller, the 'k-scheduler-toolbar' shows k-sm-date-format instead of k-lg-date-format
    // At 480px width and smaller, the table gets a little cumbersome to use
    await page.setViewportSize( { width: 616, height: 1700 });
    // Giving us 2400px of height makes it easier to see all the bookable slots at a glance

    while(true) {
      console.log('Wait until almost noon so we can grab ' + TARGET_MONTH.long_month + ' ' + TARGET_DAY + '… we are currently still ' + (await localtime_datenow(page, undefined)).local_isoString);
      if (await sleep_until_noon(page)) {
        break;
      }
    }
  } else {
    console.log('Debug mode: running at ' + (await localtime_datenow(page, undefined)).local_isoString);
    // At 768px width and smaller, we'll get the mobile view instead
    //await page.setViewportSize( { width: 768, height: 720 }); // ← Mobile
    // At 769px width and larger, we get the desktop view
    await page.setViewportSize( { width: 769, height: 720 }); // ← Desktop
  }

  console.log('WAKEUP: ' + (new Date().toISOString()) + ' UTC');

  // ========
  // Phase 5: Quickly refresh the page until the date we want becomes visible, and then book!
  // ========

  while(true) {
    console.log('BEGIN LONG WAIT');
    if (await refresh_until_date_available(page, N_DAYS_IN_FUTURE.getFullYear(), N_DAYS_IN_FUTURE.getMonth(), TARGET_MONTH.long_month, TARGET_MONTH.short_month, TARGET_DAY)) {
      break;
    }
  }

  console.log('MAIN LOOP');

  while(true) {
    console.log('DATE CORRECT: ' + (new Date().toISOString()) + ' UTC');

    // UJS XHR POST https://app.courtreserve.com/Online/Reservations/CreateReservation/13233?start=1/29/2026%209:00%20AM&end=1/29/2026%209:30%20AM&customSchedulerId=16984&courtTypeId=9&courtType=Pickleball
    let probably_time : string = await book_best_slot(page, overrideAmPm);

    if (await fill_out_form(page, 'Trying ' + probably_time + ' I think')) {

      if (process.env['GITHUB_ACTIONS'] == 'true') {
        await page.screenshot({ path: 'booked-' + LAUNCH_MODE + '.png', fullPage: true });
      } else {
        // Expect a title "to contain" a substring.
        await expect(page).toHaveTitle('Lifetime'); // "Pickleball Reservations | powered by CourtReserve"
      }
      return;
    }

    // [!TIP]
    // If you get here, we will have failed to book our slot (e.g. maybe all the slots became full right before we clicked Save)
    // In this case, the best thing we can do is loop again and try to book the next best available time.
    //
    // Every codepath of `fill_out_form` that returns `false` will also click the 'OK' button and drop you back to the main booking page.
    // We would rather not `reload` because we want to try again as fast as possible.

    let close_dialog_why_is_it_still_open : Locator = page.getByRole('dialog').getByRole('button', {name: "Close"}).first();

    if (await close_dialog_why_is_it_still_open.isVisible()) {
      console.log('Ahh we lost the lottery and now the dialog is still open! Close it please.');
      await close_dialog_why_is_it_still_open.click();
    }
    /*
- generic [active] [ref=e1]:
  - dialog [ref=e168]:
    - generic [ref=e175]:
      - generic [ref=e176]:
        - generic [ref=e177]: Book a reservation for 8/6/2026
        - generic [ref=e178]:
          - button "Close" [ref=e179] [cursor=pointer]
          - button "Save" [ref=e180] [cursor=pointer]
      - separator [ref=e181]
      - generic [ref=e182]:
        - generic [ref=e185]:
          - text: 
          - generic [ref=e187]:
            - generic [ref=e189]:
              - generic [ref=e190] [cursor=pointer]: Reservation Type *
              - listbox "Reservation Type *" [ref=e192] [cursor=pointer]:
                - option "Recreational Play - Pickleball" [selected] [ref=e193]:
                  - generic [ref=e194]: Recreational Play - Pickleball
                - button "select" [ref=e195]:
                  - generic [ref=e196]: 
                - text: 
            - generic [ref=e197]:
              - generic [ref=e198]:
                - generic [ref=e199] [cursor=pointer]: Start Time
                - generic [ref=e200]: 8:30 PM
              - generic [ref=e201]:
                - generic [ref=e202] [cursor=pointer]: Duration *
                - listbox "Duration *" [ref=e204] [cursor=pointer]:
                  - option "1 hour" [selected] [ref=e205]:
                    - generic [ref=e206]: 1 hour
                  - button "select" [ref=e207]:
                    - generic [ref=e208]: 
                  - text: 
              - generic [ref=e209]:
                - generic [ref=e210] [cursor=pointer]: End Time
                - textbox "End Time" [disabled] [ref=e211]: 9:30 PM
            - text:  
            - generic [ref=e213]:
              - generic [ref=e214] [cursor=pointer]: Player(s)
              - grid [ref=e219] [cursor=pointer]:
                - rowgroup [ref=e222]:
                  - row "# 1 Name … Cost $13.00 Due $13.00" [ref=e223]:
                    - gridcell "# 1" [ref=e224]:
                      - generic [ref=e225]: "#"
                      - generic [ref=e226]: "1"
                    - gridcell "Name …" [ref=e227]:
                      - generic [ref=e228]: Name
                      - generic [ref=e229]:
                        - generic [ref=e230]: …
                        - text: 
                    - gridcell "Cost $13.00" [ref=e231]:
                      - generic [ref=e232]: Cost
                      - generic [ref=e234]: $13.00
                    - gridcell "Due $13.00" [ref=e235]:
                      - generic [ref=e236]: Due
                      - generic [ref=e237]: $13.00
                    - gridcell [ref=e238]
            - generic: 
            - generic: "*"
        - generic [ref=e240]:
          - generic [ref=e241] [cursor=pointer]: "Total Due:"
          - generic [ref=e242] [cursor=pointer]: $13.00
        - generic [ref=e243]:
          - generic [ref=e245]:
            - generic [ref=e246] [cursor=pointer]: Court Reservations
            - generic [ref=e247]:
              - text: Payment is due upon check-in (at the time of your reservation.) Payment is not required at the time of booking. However, if you opt to prepay for your court time, any court reservation refunds due to cancelations will be returned as an account credit ...
              - generic [ref=e248] [cursor=pointer]: View More
              - text: 
          - generic [ref=e252]:
            - checkbox "Check to agree to above disclosure" [checked]
            - generic [ref=e253] [cursor=pointer]: 
            - generic [ref=e254] [cursor=pointer]: Check to agree to above disclosure
      - separator [ref=e255]

    */
  }
});

test('read upcoming reservations', async ({ page }) => {
  const all_bookings : string[] = ['Upcoming reservations:'];
  const all_bookings_by_login_idx : Map<number, InterpretExistingBooking[]> = new Map<number, InterpretExistingBooking[]>();

  test.setTimeout(120 * 1000); // Let's give it 2 minutes. Seems like the default value of 30s (https://playwright.dev/docs/test-timeouts) isn't quite enough to check 4 accounts

  // let login_ok_el: Locator = page.locator('h4').getByText('Hours of Availability');
  let login_ok_el: Locator = page.getByRole('main').getByRole('link', {name: 'BOOK A PICKLEBALL COURT'});
	/*
- img
- text: Log In to Access Your Account Don't have an account? Create Account Email
- textbox "Enter Your Email"
- text: Password
- textbox "Enter Your Password"
- img "eye"
- checkbox "Remember Me"
- text: Remember Me Forgot Password?
- button "Continue"
- separator: or
- button "Request a Code"
- button "Continue with Google":
  - img
  - text: Continue with Google
- text: By logging in, you agree to CourtReserve's
- link "Terms of Service":
  - /url: https://courtreserve.com/terms-of-use
- text: and
- link "Privacy Policy":
  - /url: https://courtreserve.com/privacy-policy
- iframe
- paragraph: © 2026 Powered by CourtReserve
- list

↓ ↓

- banner:
  - 'img "Lifetime Activities: Sunnyvale"'
  - text: Events, Camps, And Classes  Reservations  ... 
- main:
  - 'heading "Welcome to Lifetime Activities: Sunnyvale!" [level=1]'
  - heading "Fall programs are here—sign up for tennis or pickleball today!" [level=4]
  - link "BOOK A TENNIS COURT":
    - /url: https://app.courtreserve.com/Online/Reservations/Bookings/13233
  - link "BOOK A PICKLEBALL COURT":
    - /url: https://app.courtreserve.com/Online/Reservations/Bookings/13233?sId=16984
  - link "PROGRAM REGISTRATION":
    - /url: https://app.courtreserve.com/Online/Events/List/13233
  - text:  Location & Hours  755 S Mathilda Avenue, Sunnyvale, California, 94087 
  - link "(408) 735-7285":
    - /url: tel:4087357285
  - link "":
    - /url: https://www.lifetimeactivities.com
  - link "":
    - /url: https://www.instagram.com/lifetime.activities?utm_source=ig_web_button_share_sheet&igsh=ZDNlZDc0MzIxNw==
  - link " View on Google Maps ":
    - /url: https://www.google.com/maps/search/?api=1&query=755%20S%20Mathilda%20Avenue%2C%20Sunnyvale%2C%20California%2C%2094087
  - text: Monday - Saturday  8:00 AM - 10:00 PM Sunday  8:00 AM - 8:00 PM Open Now - closes 10:00 PM
- contentinfo:
  - link "Looking for a different Lifetime Activities location? Click here!":
    - /url: https://www.lifetimeactivities.com/wp-content/uploads/Lifetime-Activities-on-CourtReserve-Home-Page-Links.pdf
  - text: © 2026 Powered by
  - link "CourtReserve":
    - /url: https://courtreserve.com
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
Playwright logo
Playwright
	*/

  if(process.env['WAIVERCHECK_USERNAMES']) {
    if(process.env['WAIVERCHECK_PASSWORDS']) {
      const u_w : string[] = process.env['WAIVERCHECK_USERNAMES'].split(',');
      const p_w : string[] = process.env['WAIVERCHECK_PASSWORDS'].split(',');

      expect(u_w.length, 'WAIVERCHECK_USERNAMES and WAIVERCHECK_PASSWORDS mismatch, so probably one of them has a comma `,` or else you did not set up the Github Actions correctly').toBe(p_w.length);

      for (let i = 0; i < Math.min(u_w.length, p_w.length); i++) {
        await login_but_also_report_waiver_expiry(page, u_w[i]!, p_w[i]!, login_ok_el, all_bookings);
      }
    }
  }

  console.log('  ');
  console.log('  ');
  console.log('==============================');
  console.log('=== WAIVER CHECK CONCLUDED ===');
  console.log('==============================');
  console.log('  ');
  console.log('  ');

  if(process.env['READ_USERNAMES']) {
    if(process.env['READ_PASSWORDS']) {
      const u_array : string[] = process.env['READ_USERNAMES'].split(',');
      const p_array : string[] = process.env['READ_PASSWORDS'].split(',');

      expect(u_array.length, "READ_USERNAMES and READ_PASSWORDS don't match, so probably one of them has a comma ',' or else you didn't set up the Github Actions correctly").toBe(p_array.length);

      for (let i = 0; i < Math.min(u_array.length, p_array.length); i++) {
        // await page.goto('https://app.courtreserve.com/Online/Account/LogIn/13233');

        // await page.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );

        const cur_username : string = u_array[i]!;
        let debug_login_result : boolean = !(await login_but_also_report_waiver_expiry(page, cur_username, p_array[i]!, login_ok_el, all_bookings));
        if (debug_login_result) {
          console.log('Login FAILED?? … during `u_array/p_array[' + i + ']` but maybe we can just go directly to the target URL and it might work anyhow');
        }

        // "My Reservations"
        await page.goto('https://app.courtreserve.com/Online/Bookings/List/13233?type=1');
        const page_loaded_at : Date = new Date();

        // await page.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );
        await expect(page.locator(GENERIC_SPINNER)).toHaveCount(0, {timeout: 9 * 1000});
        /*
- banner:
  - 'img "Lifetime Activities: Sunnyvale"'
  - text: Events, Camps, And Classes  Reservations  … 
- main
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
*/
        console.log('Finished waiting, no more spinners after ' + ((new Date()).valueOf() - page_loaded_at.valueOf()) + ' millis');
/*
- banner:
  - 'img "Lifetime Activities: Sunnyvale"'
  - text: Events, Camps, And Classes  Reservations  … 
- main:
  - complementary:
    - navigation:
      - link " Personal Information":
        - /url: /Online/MyProfile/MyProfile/13233
      - link " My Family":
        - /url: /Online/MyFamily/Index/13233
      - link " My Bookings":
        - /url: /Online/Bookings/List/13233
      - link " Calendar Feed":
        - /url: /Online/MyProfile/MyCalendar/13233
      - link " My Waivers":
        - /url: /Online/MyWaivers/Index/13233
      - button " Billing "
      - link " Payment Profiles":
        - /url: /Online/PaymentOptions/Index/13233
      - link " Stringing Jobs":
        - /url: /Online/StringingJob/Index/13233
      - button " My Organizations "
  - heading "My Bookings" [level=1]
  - text: View and manage your upcoming and past bookings.
  - button "Filter"
  - tablist:
    - tab "Active" [selected]
    - tab "Cancelled"
  - tabpanel "Active"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
*/
        await expect(page.getByRole('main')).toContainText('View and manage your upcoming and past bookings');
/*
- banner:
  - 'img "Lifetime Activities: Sunnyvale"'
  - text: Events, Camps, And Classes  Reservations  … 
- main:
  - complementary:
    - navigation:
      - link " Personal Information":
        - /url: /Online/MyProfile/MyProfile/13233
      - link " My Family":
        - /url: /Online/MyFamily/Index/13233
      - link " My Bookings":
        - /url: /Online/Bookings/List/13233
      - link " Calendar Feed":
        - /url: /Online/MyProfile/MyCalendar/13233
      - link " My Waivers":
        - /url: /Online/MyWaivers/Index/13233
      - button " Billing "
      - link " Payment Profiles":
        - /url: /Online/PaymentOptions/Index/13233
      - link " Stringing Jobs":
        - /url: /Online/StringingJob/Index/13233
      - button " My Organizations "
  - heading "My Bookings" [level=1]
  - text: View and manage your upcoming and past bookings.
  - button "Filter"
  - tablist:
    - tab "Active" [selected]
    - tab "Cancelled"
  - tabpanel "Active"
  - text: 1 Booking Found
  - heading "Recreational Play - Pickleball" [level=5]
  - text:  Fri, Nov 13th, 9:00 PM - 10:00 PM  …   Pickleball
  - button "Edit Reservation"
  - link "Pay":
    - /url: /Online/MyBalance/PayMyBalance/13233?reservationId=63752759
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"

* OR *

- banner:
  - 'img "Lifetime Activities: Sunnyvale"'
  - text: Events, Camps, And Classes  Reservations  … 
- main:
  - complementary:
    - navigation:
      - link " Personal Information":
        - /url: /Online/MyProfile/MyProfile/13233
      - link " My Family":
        - /url: /Online/MyFamily/Index/13233
      - link " My Bookings":
        - /url: /Online/Bookings/List/13233
      - link " Calendar Feed":
        - /url: /Online/MyProfile/MyCalendar/13233
      - link " My Waivers":
        - /url: /Online/MyWaivers/Index/13233
      - button " Billing "
      - link " Payment Profiles":
        - /url: /Online/PaymentOptions/Index/13233
      - link " Stringing Jobs":
        - /url: /Online/StringingJob/Index/13233
      - button " My Organizations "
  - heading "My Bookings" [level=1]
  - text: View and manage your upcoming and past bookings.
  - button "Filter"
  - tablist:
    - tab "Active" [selected]
    - tab "Cancelled"
  - tabpanel "Active"
  - text: No bookings found Try changing the filters or come back after you have made a reservation.
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
- region "Notifications"
*/
        const bookings_visible : Locator = page.getByText('No bookings found').or(page.getByRole('button', {name: "Edit Reservation"})).first();
        await expect(bookings_visible).toBeVisible();
        // console.log( await page.getByRole('tabpanel', {name: 'Active'}).first().evaluate(el => el.innerHTML) );
        console.log("\r\n\r\nFinished loading? Text is starting to appear after total " + ((new Date()).valueOf() - page_loaded_at.valueOf()) + " millis\r\n\r\n");
        await page.screenshot({ path: 'main_loading.' + cur_username.substring(0, 1) + i + '.png', fullPage: true });
        await page.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );

        let activeBooking_els : Locator = page.locator('div.booking-card-desktop-content-list');
        // await page.waitForTimeout(2.0 * 1000.0);
        // console.log( await page.getByRole('tabpanel', {name: 'Active'}).first().evaluate(el => el.innerHTML) );
    // await page.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );

        // TODO(from joseph): If there's any funny business with how text is rendered, use `.allTextContents()` instead to grab the raw HTML text
        let activeBookings_default: string[] = await activeBooking_els.allInnerTexts();

        /*
<div class="acss-12azmuq" data-testid="booking-list-active">
 <div data-testid="booking-count" style="font-weight: 600; font-size: 24px; margin-bottom: 16px;">1 Booking Found</div>
 <div data-testid="booking-card-wrapper-63656436">
  <div class="booking-card-desktop booking-card-desktop-63656436 acss-1mn0lef" data-testid="booking-card" style="--border-color: #e1f2ae;">
   <div class="booking-card-desktop-content ant-flex css-ry7cab css-var-_r_3_ ant-flex-align-stretch ant-flex-vertical" data-testid="booking-card-content" style="flex-direction: column; gap: 16px;">
    <div class="ant-flex css-ry7cab css-var-_r_3_ ant-flex-align-center" data-testid="booking-card-header" style="flex-direction: row; gap: 16px;">
     <div class="booking-card-desktop-header ant-flex css-ry7cab css-var-_r_3_ ant-flex-align-center" style="flex-direction: row; gap: 8px;">

      <div class="booking-card-desktop-header-indicator-wrapper" data-testid="type-indicator-wrapper">
       <div class="booking-card-desktop-header-indicator" data-testid="type-indicator" style="background-color: rgb(225, 242, 174);"></div>
      </div>
      <h5 data-testid="type-name">Recreational Play - Pickleball</h5>
     </div>
     <div class="ant-flex css-ry7cab css-var-_r_3_ ant-flex-align-center" data-testid="booking-card-badges" style="flex-direction: row; gap: 8px;"></div>
    </div>
    <div class="booking-card-desktop-content-list ant-flex css-ry7cab css-var-_r_3_ ant-flex-align-stretch ant-flex-vertical" data-testid="content-list" style="flex-direction: column; gap: 8px;">
     <div class="ant-flex css-ry7cab css-var-_r_3_ ant-flex-wrap-wrap ant-flex-align-baseline" data-testid="row-date-and-times" style="flex-direction: row; font-size: 16px; gap: 8px;">
      <i class="fa fa-light fa-calendar-clock"></i>
      <div class="row-text ant-flex css-ry7cab css-var-_r_3_" style="flex-direction: row;">Sun, Nov 8th,  9:30 AM - 10:00 AM</div>
     </div>
     <div class="ant-flex css-ry7cab css-var-_r_3_ ant-flex-wrap-wrap ant-flex-align-baseline" data-testid="row-members" style="flex-direction: row; font-size: 16px; gap: 8px;">
      <i class="fa fa-light fa-user-group"></i>
      <div class="row-text ant-flex css-ry7cab css-var-_r_3_" style="flex-direction: row;">
       <div class="ant-flex css-ry7cab css-var-_r_3_ ant-flex-wrap-wrap" data-testid="booking-tooltip" style="flex-direction: row;">
        <div class="ant-flex css-ry7cab css-var-_r_3_ ant-flex-wrap-wrap ant-flex-align-center" data-testid="booking-tooltip-group-0" style="flex-direction: row; margin-right: 4px;">
	 <div class="ant-flex css-ry7cab css-var-_r_3_ ant-flex-wrap-wrap ant-flex-align-center" data-testid="booking-tooltip-member-0-0" style="flex-direction: row; margin-right: 4px;">
	  <div class="ant-flex css-ry7cab css-var-_r_3_" style="flex-direction: row; gap: 4px;"> ... <i class="fa-solid fa-circle-dollar" data-testid="booking-tooltip-unpaid-icon-0-0" id="base-ui-_r_10_" style="color: red; font-size: 20px; cursor: pointer; display: grid; place-items: center;"></i></div>
         </div>
	</div>
       </div>
      </div>
     </div>
     <div class="ant-flex css-ry7cab css-var-_r_3_ ant-flex-wrap-wrap ant-flex-align-baseline" data-testid="row-courts" style="flex-direction: row; font-size: 16px; gap: 8px;">
      <i class="fa fa-light fa-table-cells-large"></i>
      <div class="row-text ant-flex css-ry7cab css-var-_r_3_" style="flex-direction: row;">Pickleball</div>
     </div>
    </div>

   </div>
   <div class="booking-card-desktop-actions ant-flex css-ry7cab css-var-_r_3_ ant-flex-align-stretch ant-flex-justify-center ant-flex-vertical" data-testid="booking-card-actions" style="flex-direction: column; gap: 16px;">
    <button data-testid="details-btn" type="button" class="ant-btn css-ry7cab css-var-_r_3_ ant-btn-default ant-btn-color-primary ant-btn-variant-outlined acss-kxblvm m-0 w-100" style="background-color: transparent;"><span>Edit Reservation</span></button>
    <a href="/Online/MyBalance/PayMyBalance/13233?reservationId=63656436" data-testid="pay-btn" class="ant-btn css-ry7cab css-var-_r_3_ ant-btn-primary ant-btn-color-primary ant-btn-variant-solid acss-kxblvm m-0 w-100" tabindex="0" aria-disabled="false"><span>Pay</span></a>
   </div>
  </div>
 </div>
</div>

<!-- ↑ NEW ...just the payment button is different, and maybe a bit of styling -->
<!-- OLD ↓ -->

<div class="booking-list ant-flex css-sfktup ant-flex-align-stretch ant-flex-vertical" data-testid="booking-list-active" style="width: 100%; height: 100%; gap: 12px;">
  <div data-testid="booking-count" style="font-weight: 600; font-size: 24px; margin-bottom: 16px;">1 Booking Found</div>
  <div data-testid="booking-card-wrapper-58636963">
   <div class="booking-card-desktop booking-card-desktop-58636963" data-testid="booking-card" style="--border-color: #e1f2ae;">
    <div class="booking-card-desktop-content ant-flex css-sfktup ant-flex-align-stretch ant-flex-vertical" data-testid="booking-card-content" style="gap: 16px;">
     <div class="ant-flex css-sfktup ant-flex-align-center" data-testid="booking-card-header" style="gap: 16px;">
      <div class="booking-card-desktop-header ant-flex css-sfktup ant-flex-align-center" style="gap: 8px;">
*/
       // The `booking-card-desktop-header-indicator` is a circle icon, essentially.
/*
       <div class="booking-card-desktop-header-indicator-wrapper" data-testid="type-indicator-wrapper">
        <div class="booking-card-desktop-header-indicator" data-testid="type-indicator" style="background-color: rgb(225, 242, 174);"></div>
       </div>
       <h5 data-testid="type-name">Recreational Play - Pickleball</h5>
      </div>
      <div class="ant-flex css-sfktup ant-flex-align-center" data-testid="booking-card-badges" style="gap: 8px;"></div>
     </div>
     <div class="booking-card-desktop-content-list ant-flex css-sfktup ant-flex-align-stretch ant-flex-vertical" data-testid="content-list" style="gap: 8px;">
      <div class="ant-flex css-sfktup ant-flex-wrap-wrap ant-flex-align-baseline" data-testid="row-date-and-times" style="font-size: 16px; color: rgb(117, 116, 116); gap: 8px;">
       <i class="fa fa-light fa-calendar-clock"></i>
       <div class="row-text ant-flex css-sfktup">Mon, Aug 17th,  8:30 PM - 9:30 PM</div>
      </div>
      <div class="ant-flex css-sfktup ant-flex-wrap-wrap ant-flex-align-baseline" data-testid="row-members" style="font-size: 16px; color: rgb(117, 116, 116); gap: 8px;">
       <i class="fa fa-light fa-user-group"></i>
       <div class="row-text ant-flex css-sfktup">
        <div class="ant-flex css-sfktup ant-flex-wrap-wrap" data-testid="booking-tooltip">
         <div class="ant-flex css-sfktup ant-flex-wrap-wrap ant-flex-align-center" data-testid="booking-tooltip-group-0" style="margin-right: 4px;">
          <div class="ant-flex css-sfktup ant-flex-wrap-wrap ant-flex-align-center" data-testid="booking-tooltip-member-0-0" style="margin-right: 4px;">
           <div class="ant-flex css-sfktup" style="gap: 4px;"> ... <i class="fa-solid fa-circle-dollar" data-testid="booking-tooltip-unpaid-icon-0-0" aria-describedby="_r_2_" style="color: red; font-size: 20px; cursor: pointer; display: grid; place-items: center;"></i></div>
          </div>
         </div>
        </div>
       </div>
      </div>
      <div class="ant-flex css-sfktup ant-flex-wrap-wrap ant-flex-align-baseline" data-testid="row-courts" style="font-size: 16px; color: rgb(117, 116, 116); gap: 8px;">
       <i class="fa fa-light fa-table-cells-large"></i>
       <div class="row-text ant-flex css-sfktup">Pickleball</div>
      </div>
     </div>
*/
    // This is the end of `.booking-card-desktop-content` and the rest is the [Edit Reservation] button + [Pay] button
/*
    </div>
    <div class="booking-card-desktop-actions ant-flex css-sfktup ant-flex-align-stretch ant-flex-justify-center ant-flex-vertical" data-testid="booking-card-actions" style="gap: 16px;">
     <div><a href="/Online/MyProfile/Reservation/13233/58636963" data-testid="details-btn" class="ant-btn css-sfktup ant-btn-primary ant-btn-color-primary ant-btn-variant-solid ant-btn-background-ghost m-0 w-100" tabindex="0" aria-disabled="false"><span>Edit Reservation</span></a></div>
     <a href="/Online/MyBalance/PayMyBalance/13233?reservationId=58636963" data-testid="pay-btn" class="ant-btn css-sfktup ant-btn-primary ant-btn-color-primary ant-btn-variant-solid btn-primary m-0 w-100" tabindex="0" aria-disabled="false"><span>Pay</span></a>
    </div>
   </div>
  </div>
</div>
        */

        all_bookings.push(...activeBookings_default);
        all_bookings.push('───');

        let parsed_bookings : InterpretExistingBooking[] = new Array<InterpretExistingBooking>();
        for (const activeBooking_one of await activeBooking_els.all()) {
          parsed_bookings.push(interpret_existing_booking(await activeBooking_one.innerText(), await activeBooking_one.ariaSnapshot(), await activeBooking_one.innerHTML()));
        }
        all_bookings_by_login_idx.set(i, parsed_bookings);

        if (debug_login_result) {
          console.log('So what is happening now?');
          await page.locator('body').ariaSnapshot().then(function(val) { console.log(val); } );
          await page.screenshot({ path: 'login-result_unknown.' + cur_username.substring(0, 1) + i + '.png', fullPage: true });
          if (activeBookings_default.length == 0) {
            console.log();
            throw new Error("Okay at this point we can't trust the result. Fail fast.");
          }
        }


      } // end for i

      const write_timestamp: SerializedDate = await localtime_datenow(page, undefined);
      all_bookings.push('This page was last refreshed on... ' + write_timestamp.local_isoString);

      all_bookings.push(suggest_autocancel(all_bookings_by_login_idx));

      console.log('FOUND: ' + all_bookings.join('\n'));

      fs.mkdirSync('upcoming_reservations', { recursive: true });
      fs.writeFileSync('upcoming_reservations/lifetime_activities.txt', all_bookings.join('\n'), 'utf8');
    } // end PASSWORDS
  } // end USERNAMES
});

test('logic self-test', async ({ }) => {
  const halfHourAfter_actual: string = halfHourAfter('8:30 PM');
  if (halfHourAfter_actual != '9:00 PM') {
    throw new Error('Wrong time increment → ' + halfHourAfter_actual);
  }

  const allAvailable_in: Array<string> = ['7:00 PM', '7:30 PM', '8:00 PM', '8:30 PM', '9:00 PM', '9:30 PM'];
  const allAvailable_actual: Array<string> = topPriorityFullHourReservable(allAvailable_in, FAVOURITE_TIMES_BEST_FIRST['PM']);
  if (allAvailable_actual[0] != '8:30 PM') {
    throw new Error("Why didn't " + JSON.stringify(FAVOURITE_TIMES_BEST_FIRST['PM']) + ' take priority? Instead we got ' + JSON.stringify(allAvailable_actual));
  }

 if (new Set(allAvailable_actual).size !== allAvailable_actual.length) {
    throw new Error('Is this supposed to be unique or what: ' + JSON.stringify(allAvailable_actual));
  }

 const test_existingbooking : string = `Tue, Sep 29th, 8:30 PM - 9:30 PM
FIRSTNAME LASTNAME
Pickleball`;
  const actual_booking : InterpretExistingBooking = interpret_existing_booking(test_existingbooking, 'test1', 'test2');
  if (actual_booking.booking_person_fullname != 'FIRSTNAME LASTNAME') {
    throw new Error('Name detection made a mistake during self-test' + JSON.stringify(actual_booking));
  }
  if (actual_booking.booking_day_desc != 'Tue, Sep 29th') {
    throw new Error('Day detection made a mistake during self-test' + JSON.stringify(actual_booking));
  }
  if (actual_booking.booking_time_desc != '8:30 PM - 9:30 PM') {
    throw new Error('Time detection made a mistake during self-test' + JSON.stringify(actual_booking));
  }

  const test_duplicatebookings : Map<number, InterpretExistingBooking[]> = new Map<number, InterpretExistingBooking[]>()
  test_duplicatebookings.set(1, [
    actual_booking,
    interpret_existing_booking(`Mon, Sep 28th, 8:30 PM - 9:30 PM
FIRSTNAME LASTNAME
Pickleball`, 'a1', 'h1')
  ]);

  test_duplicatebookings.set(2, []);
  test_duplicatebookings.get(2)!.push(interpret_existing_booking(`Wed, Sep 30th, 8:30 PM - 9:30 PM
SECOND_PERSON
Pickleball`, 'a1', 'h1'));
  test_duplicatebookings.get(2)!.push(interpret_existing_booking(`Tue, Sep 29th, 8:30 PM - 9:30 PM
SECOND_PERSON
Pickleball`, 'a2', 'h2'));

  const actual_autocancel : string = suggest_autocancel(test_duplicatebookings);
  if (actual_autocancel.indexOf('already have another Tue, Sep 29th @ 8:30 PM - 9:30 PM') == -1) {
    throw new Error('Wrong/non-deterministic duplicate detected? ' + JSON.stringify(actual_autocancel));
  }
  if (actual_autocancel.indexOf('cancel the FIRSTNAME LASTNAME') == -1) {
    throw new Error('Who are you recommending that we modify? ' + JSON.stringify(actual_autocancel));
  }
  if (actual_autocancel.indexOf('cancel the SECOND_PERSON') != -1) {
    throw new Error('Who are you recommending that we modify? ' + JSON.stringify(actual_autocancel));
  }

  if (actual_autocancel.split('…').length != 2) {
    throw new Error('Too many recommended duplicates' + JSON.stringify(actual_autocancel));
  }

  console.log('All pass');
});

test('timecheck', async ({ page }) => {
  console.log('Would target ' + new Date(await n_days_in_future_valueOf_safe(page)).toString() + ' for LAUNCH_MODE=' + LAUNCH_MODE);

  const test_read_consolidated : ReadConsolidated = {
    Data: [
      {
	Id: "Pickleball11/04/2026 16:00:00", Title: null, Description: null,
	IsAllDay: false,
        Start: "\/Date(1793808000000)\/", End: "\/Date(1793809800000)\/",
        StartTimezone: null, EndTimezone: null, RecurrenceRule: null, RecurrenceException: null,
	CourtType: "Pickleball",
        AvailableCourts: 1,
        IsClosed: false,
        IsInPast: true,
        IsWaitListSlot: false, ShowWaitList: false, WaitListCount: null,
        IsAvailableTemplate: false, IsCourtAssignmentHiddenOnPortal: false,
        MemberIds: [], AvailableCourtIds: [55555], QueuedMembers: [],
        ShowCourtWaitlistOrderNumber: false,
        CourtTypeId: 9
      }
    ],
    Total: 1,
    AggregateResults: null,
    Errors: null
  };
  console.log('Testing ReadConsolidated parser: ' + (await localtime_slotstart(page, test_read_consolidated.Data[0]!)).local_shortTime);
});


// Try:
//   cd app_courtreserve_com/
//
//   DEV_U=user@name.com DEV_P=passwd OVERRIDE_AMPM=AM npx playwright test --ui
//   READ_USERNAMES=user@name.com READ_PASSWORDS=passwd WAIVERCHECK_USERNAMES=user@name.com WAIVERCHECK_PASSWORDS=passwd npx playwright test --ui
//   U=user@name.com P=passwd OVERRIDE_AMPM=PM npx playwright test main/example.spec.ts
//   npx playwright test --headed
//   npx tsc --noEmit
