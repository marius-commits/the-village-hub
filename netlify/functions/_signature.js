// Village Hub email signature v2 (approved by Marius 8 Dec 2026): animated banner, contact block, booking buttons.
// Same HTML as the booking-confirmed email in supabase/functions/wifi-booking-voucher-next/_signature.js.
// Website client emails import this CommonJS copy; tests keep the two sources identical.
const VH_SIGNATURE_HTML = `<div dir="ltr">
<table cellpadding="0" cellspacing="0" border="0" width="600" style="width:600px;max-width:600px;border-collapse:collapse;font-family:Inter,Arial,Helvetica,sans-serif;color:#2A2118">
  <tbody>
    <tr>
      <td style="padding:0 0 16px">
        <table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
          <tbody>
            <tr>
              <td width="4" style="width:4px;background-color:#C9A24B;font-size:0;line-height:0">&nbsp;</td>
              <td style="padding:2px 0 2px 16px">
                <div style="font-family:Fraunces,Georgia,'Times New Roman',serif;font-size:21px;line-height:26px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:#6B4423">The Village Hub team</div>
                <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:20px;font-weight:bold;letter-spacing:2.5px;color:#8A7A2E;text-transform:uppercase">Coworking &nbsp;|&nbsp; Boardrooms &nbsp;|&nbsp; Stays</div>
                <div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;letter-spacing:1.5px;margin:0 0 8px;color:#6F6355;text-transform:uppercase">Nooitgedacht Village &nbsp;|&nbsp; Stellenbosch</div>
                <table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:21px;color:#2A2118"><tbody><tr><td style="padding:0 10px 0 0;font-size:11px;font-weight:bold;letter-spacing:1.5px;color:#8A7A2E">E</td><td style="padding:0"><a href="mailto:hello@villagehub.co.za" style="color:#2A2118;text-decoration:none" target="_blank">hello@villagehub.co.za</a></td></tr><tr><td style="padding:0 10px 0 0;font-size:11px;font-weight:bold;letter-spacing:1.5px;color:#8A7A2E">T</td><td style="padding:0"><a href="tel:+27632603513" style="color:#2A2118;text-decoration:none" target="_blank">+27 63 260 3513</a> <span style="color:#6F6355;font-size:12px">(WhatsApp &amp; calls)</span></td></tr><tr><td style="padding:0 10px 0 0;font-size:11px;font-weight:bold;letter-spacing:1.5px;color:#8A7A2E">W</td><td style="padding:0"><a href="https://www.villagehub.co.za/" style="color:#2A2118;text-decoration:none" target="_blank">www.villagehub.co.za</a></td></tr><tr><td valign="top" style="padding:0 10px 0 0;font-size:11px;font-weight:bold;letter-spacing:1.5px;color:#8A7A2E">A</td><td style="padding:0">1st Floor, The Foundry, Sauvignon Street<br>Nooitgedacht Village, Stellenbosch 7600</td></tr></tbody></table>
              </td>
            </tr>
          </tbody>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:0;line-height:0;font-size:0">
        <a href="https://www.villagehub.co.za/" target="_blank" style="text-decoration:none;border:0"><img src="https://lcrjcdlydlfrohtppmky.supabase.co/storage/v1/object/public/email-assets/village-hub-signature-banner.gif" width="600" height="200" alt="The Village Hub | Coworking, Boardrooms &amp; Stays | Nooitgedacht Village, Stellenbosch" border="0" style="display:block;width:600px;height:200px;border:0;outline:none;background-color:#6B4423;color:#E3C878;font-family:Arial,Helvetica,sans-serif;font-size:14px"></a>
      </td>
    </tr>
    <tr>
      <td style="padding:12px 0 0">
        <table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tbody><tr><td style="padding:0 8px 0 0"><table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tbody><tr><td align="center" bgcolor="#6B4423" style="background-color:#6B4423;border:1px solid #6B4423;border-radius:3px;padding:7px 13px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:14px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase"><a href="https://www.villagehub.co.za/hot-desk-stellenbosch" target="_blank" style="color:#FFFFFF;text-decoration:none;display:inline-block">Book a desk</a></td></tr></tbody></table></td><td style="padding:0 8px 0 0"><table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tbody><tr><td align="center" bgcolor="#6B4423" style="background-color:#6B4423;border:1px solid #6B4423;border-radius:3px;padding:7px 13px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:14px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase"><a href="https://www.villagehub.co.za/boardroom-hire-stellenbosch" target="_blank" style="color:#FFFFFF;text-decoration:none;display:inline-block">Book a boardroom</a></td></tr></tbody></table></td><td style="padding:0 8px 0 0"><table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tbody><tr><td align="center" bgcolor="#FFFFFF" style="background-color:#FFFFFF;border:1px solid #C9A24B;border-radius:3px;padding:7px 13px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:14px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase"><a href="https://www.villagehub.co.za/accommodation" target="_blank" style="color:#6B4423;text-decoration:none;display:inline-block">Village Stay</a></td></tr></tbody></table></td><td style="padding:0 8px 0 0"><table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tbody><tr><td align="center" bgcolor="#FFFFFF" style="background-color:#FFFFFF;border:1px solid #C9A24B;border-radius:3px;padding:7px 13px;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:14px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase"><a href="https://wa.me/27632603513" target="_blank" style="color:#6B4423;text-decoration:none;display:inline-block">WhatsApp us</a></td></tr></tbody></table></td></tr></tbody></table>
      </td>
    </tr>
  </tbody>
</table>
</div>`;

module.exports = { VH_SIGNATURE_HTML };
