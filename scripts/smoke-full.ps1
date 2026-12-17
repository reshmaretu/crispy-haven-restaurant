$out = "C:\web\smoke-full-result.txt"
"" | Out-File $out
$pass = 0; $fail = 0
function Log($m) { Add-Content -Path $out -Value $m }
function Check($name, $cond, $detail = "") {
  if ($cond) { $script:pass++; Log ("PASS  $name" + $(if($detail){" :: $detail"}else{""})) }
  else { $script:fail++; Log ("FAIL  $name :: $detail") }
}
function Req($method, $url, $body, $token) {
  $h = @{ }
  if ($token) { $h["Authorization"] = "Bearer $token" }
  $p = @{ Uri = $url; Method = $method; UseBasicParsing = $true }
  if ($body) { $p["ContentType"] = "application/json"; $p["Body"] = ($body | ConvertTo-Json -Depth 8) }
  if ($token) { $p["Headers"] = $h }
  try {
    $r = Invoke-WebRequest @p
    return @{ ok = $true; status = $r.StatusCode; data = ($r.Content | ConvertFrom-Json -ErrorAction SilentlyContinue) }
  } catch {
    $s = 0; $b = ""
    try { $s = $_.Exception.Response.StatusCode.value__; $b = (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() } catch {}
    $d = $null; try { $d = $b | ConvertFrom-Json } catch {}
    return @{ ok = $false; status = $s; raw = $b; data = $d }
  }
}
$V = "http://localhost:5173/api/v1"

Log "=== CRISPY HAVEN SMOKE TEST (via Vite :5173, full chain) ==="
Log "Time: $(Get-Date)"
Log ""

# ---------- A. Public endpoints ----------
Log "--- A. Public endpoints (no auth) ---"
$m = Req GET "$V/menu"
Check "GET /menu" ($m.ok -and $m.data.menu.Count -gt 0) ("items=" + $m.data.menu.Count)
$item = $m.data.menu | Where-Object { $_.stock -ne 0 } | Select-Object -First 1
Log "  using item: $($item.id) $($item.name) price=$($item.price)"

$o = Req POST "$V/orders" @{ orderType = "take-out"; clientRef = "smoke-test-$(Get-Random)"; items = @(@{ id = $item.id; quantity = 2 }) }
$oid = $o.data.orderId
$total = [double]$item.price * 2
Check "POST /orders (create)" ($o.ok -and $oid) ("order=" + $oid + " total=" + $total)

$s = Req GET "$V/status"
Check "GET /status" ($s.ok -and ($s.data.orders | Where-Object { $_.id -eq $oid })) ("order $oid visible on board")

$bad = Req POST "$V/orders" @{ orderType = "take-out"; paymentType = "Card"; items = @(@{ id = $item.id; quantity = 1 }) }
Check "POST /orders rejects paymentType (BUG-002)" (-not $bad.ok -and $bad.status -eq 400) ("status=" + $bad.status)

# ---------- B. Auth: staff logins ----------
Log ""
Log "--- B. Staff logins ---"
$kt = Req POST "$V/auth/login" @{ username = "kitchen@crispyhaven.local"; password = $env:SMOKE_KITCHEN_PASSWORD }
Check "login kitchen" ($kt.ok -and $kt.data.token) ("role=" + $kt.data.user.role)
$ktok = $kt.data.token

$ct = Req POST "$V/auth/login" @{ username = "cashier@crispyhaven.local"; password = $env:SMOKE_CASHIER_PASSWORD }
Check "login cashier" ($ct.ok -and $ct.data.token) ("role=" + $ct.data.user.role + $(if(-not $ct.ok){" raw=" + $ct.raw}else{""}))
$ctok = $ct.data.token

$wl = Req POST "$V/auth/login" @{ username = "kitchen@crispyhaven.local"; password = "wrong" }
Check "login wrong password rejected" (-not $wl.ok -and $wl.status -eq 401) ("status=" + $wl.status)

# ---------- C. JWT gateways (Kong) ----------
Log ""
Log "--- C. Kong JWT gate ---"
$nl = Req GET "$V/orders"
Check "GET /orders no token -> 401" (-not $nl.ok -and $nl.status -eq 401) ("status=" + $nl.status)

$gt = Req GET "$V/orders" $null "garbage.token.here"
Check "GET /orders bad token -> 401" (-not $gt.ok -and $gt.status -eq 401) ("status=" + $gt.status)

if ($ktok) {
  $kl = Req GET "$V/orders" $null $ktok
  Check "GET /orders kitchen token -> 200" ($kl.ok) ("count=" + $kl.data.orders.Count)
}

# ---------- D. Full order lifecycle ----------
Log ""
Log "--- D. Order lifecycle: order $oid (total $total) ---"
if ($ktok -and $ctok) {
  $p1 = Req PATCH "$V/orders/$oid" @{ fulfillmentStatus = "preparing" } $ktok
  Check "kitchen: received -> preparing" ($p1.ok -and $p1.data.order.fulfillmentStatus -eq "preparing") ("status=" + $p1.status)

  $np = Req PATCH "$V/orders/$oid" @{ fulfillmentStatus = "ready" } $ctok
  Check "cashier cannot move to ready -> 403" (-not $np.ok -and $np.status -eq 403) ("status=" + $np.status)

  $kp = Req POST "$V/orders/pay" @{ order_id = $oid; payment_type = "Cash"; discountType = "NONE"; cash_tendered = 1000 } $ktok
  Check "kitchen cannot pay -> 403" (-not $kp.ok -and $kp.status -eq 403) ("status=" + $kp.status)

  $tender = [math]::Ceiling($total) + 50
  $pay = Req POST "$V/orders/pay" @{ order_id = $oid; payment_type = "Cash"; discountType = "NONE"; discountId = ""; cash_tendered = $tender; idempotency_key = "smoke-$oid-$(Get-Random)" } $ctok
  Check "cashier: pay Cash" ($pay.ok -and $pay.data.payment_status -eq "PAID") ("status=" + $pay.status + " change=" + $pay.data.change_due)

  $rc = Req GET "$V/orders/$oid/receipt" $null $ctok
  Check "cashier: receipt" ($rc.ok -and $rc.data.receipt.receipt_number) ("receipt=" + $rc.data.receipt.receipt_number)

  $p2 = Req PATCH "$V/orders/$oid" @{ fulfillmentStatus = "ready" } $ktok
  Check "kitchen: preparing -> ready" ($p2.ok -and $p2.data.order.fulfillmentStatus -eq "ready") ("status=" + $p2.status)

  $kc = Req PATCH "$V/orders/$oid" @{ fulfillmentStatus = "completed" } $ktok
  Check "kitchen cannot complete -> 403" (-not $kc.ok -and $kc.status -eq 403) ("status=" + $kc.status)

  $p3 = Req PATCH "$V/orders/$oid" @{ fulfillmentStatus = "completed" } $ctok
  Check "cashier: ready -> completed" ($p3.ok -and $p3.data.order.fulfillmentStatus -eq "completed") ("status=" + $p3.status)

  $iv = Req PATCH "$V/orders/$oid" @{ fulfillmentStatus = "preparing" } $ktok
  Check "invalid transition rejected -> 409" (-not $iv.ok -and $iv.status -eq 409) ("status=" + $iv.status)

  $rf = Req POST "$V/auth/refresh" $null $ktok
  Check "POST /auth/refresh" ($rf.ok -and $rf.data.token) ("new token issued")

  $lo = Req POST "$V/auth/logout" $null $ktok
  Check "POST /auth/logout" ($lo.ok) ("status=" + $lo.status)
} else {
  Log "SKIP lifecycle: missing tokens"
}

Log ""
Log "=== RESULT: $pass passed, $fail failed ==="
Log "DONE"
