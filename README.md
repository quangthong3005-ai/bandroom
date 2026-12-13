# BandRoom

BandRoom là app dùng trên điện thoại cho các thành viên trong band, gồm setlist, sheet, metronome và backing track tách stems. Bản này đã chạy được, chưa phải bản mẫu.

- **Thành viên**: mở link một lần khi có mạng, *Thêm vào màn hình chính*, sau đó app dùng **offline**. Mỗi lần online app tự tải phần mới.
- **Admin (bạn)**: chạy `npm run admin` trên Mac để kéo thả sheet và stems, sắp xếp setlist, rồi bấm **Publish cho band**.

Không cần server hay database riêng và không tốn phí. App được host trên **GitHub Pages**.

---

## 1. Cài đặt lần đầu (~10 phút)

Cần cài **Node 18+** và **git** (macOS có sẵn `afconvert` để nén WAV sang AAC).

```bash
cd ~/Documents/Projects/bandroom
git init -b main && git add -A && git commit -m "BandRoom"
gh repo create bandroom --public --source . --push     # hoặc tạo repo trên github.com rồi git push
```

Trên GitHub, vào repo → **Settings → Pages → Source: GitHub Actions**. Workflow `.github/workflows/pages.yml` sẽ tự deploy thư mục `public/`.

Link gửi cho band: `https://<username>.github.io/bandroom/`

**Trên điện thoại thành viên:**
- iPhone: mở bằng Safari → nút Chia sẻ → **Thêm vào MH chính**
- Android: mở bằng Chrome → ⋮ → **Cài đặt ứng dụng**

Mở app lần đầu khi có Wi-Fi để app tải hết dữ liệu về máy. Trong **Cài đặt**, mỗi người chọn **"Phần tôi chơi"** để dùng nút *Tắt phần của tôi* (chơi minus-one).

## 2. Quy trình của admin

```bash
npm run admin        # mở http://localhost:5174
```

**Bài hát → + Thêm**
- Điền tone, BPM, nhịp, "Phách 1 lúc (giây)" (thời điểm phách 1 trong file stems, để click khớp nhạc) và các marker đoạn (`0:16 Verse 1`…).
- **Sheet**: kéo thả PDF/PNG/JPG, dùng ◀ ▶ để sắp thứ tự.
- **Stems**: trong Logic, export stems (*File → Export → All Tracks as Audio Files*, hoặc bounce các bus Drums/Bass/Gtr/Keys/Others), tất cả **bắt đầu cùng điểm 0**. Kéo cả loạt file vào ô "Kéo thả tất cả stems"; app nhận diện từng stem theo tên file (`drum`, `bass`, `gtr`, `key/piano/synth`, `vox`, `click/count`, còn lại là `others`).
- WAV được tự chuyển sang **AAC 128 kbps mono**. File nhẹ khoảng 1 MB mỗi phút cho mỗi stem, và điện thoại không bị hết RAM khi phát 6–7 stem cùng lúc.
- **Click/Count stem**: có thể đưa luôn file Count.wav hoặc click track xuất từ Logic vào ô *Click / Count*. Bài nào **đổi tempo giữa bài** thì nên dùng cách này, vì click của app chỉ theo 1 BPM.

**Cấu trúc & hợp âm (theo ô nhịp)**
- Tạo các đoạn Intro / Verse / Chorus…, gõ hợp âm rồi Enter. Mỗi hợp âm mặc định dài **1 ô** theo nhịp bài: 4/4 là 4 phách, 3/4 là 3 phách.
- Chỉnh độ dài bằng −/+, hoặc gõ `Am:2` (2 phách). `%` = lặp hợp âm trước 1 ô.
- Có **ô lấy đà** (chọn số phách). Đoạn không ghi hợp âm thì nhập số ô.
- App tự tính đoạn nào từ ô mấy đến ô mấy và vào lúc mấy giây (dựa trên BPM và "Ô 1 bắt đầu lúc").
- **Nhập nhanh bằng chữ**: dán cả bài dạng `[Verse 1]` + `C G Am F`.
- **Xuất PDF hợp âm**.
- Nếu setlist đổi tone cho một buổi, chord chart tự dịch giọng theo tone đó.

**Mixer trong Admin**: nghe thử stems với M/S/volume và click. Thanh chạy trên chord chart cho biết nhạc đang ở ô nào. Nút **±10ms / Đặt = vị trí hiện tại** dùng để căn "Ô 1 bắt đầu lúc" cho click khớp nhạc.

**🎼 Soạn bản nhạc** (trong mục Sheet & bản nhạc): trình soạn nhạc dùng phím tắt giống MuseScore.
- `N` bật/tắt chế độ nhập nốt, `A`–`G` nhập nốt, `⇧+chữ` thêm nốt vào hợp âm.
- `2`–`7` trường độ, `.` chấm dôi, `0` dấu lặng, `↑↓` nửa cung, `⌘↑↓` quãng 8, `T` dấu nối.
- `⌘K` ghi hợp âm, `⌘L` ghi lời, `⌘B` thêm ô, `Space` phát thử. Click lên khuông khi đang nhập nốt để đặt nốt theo cao độ.
- Có nhiều khuông (Sol / Fa / Đô / Piano 2 khuông), hoá biểu, ô lấy đà, staccato/accent/tenuto/fermata.
- Nút *Lấy hợp âm từ chord chart* điền sẵn hợp âm của bài vào bản nhạc.
- Xuất **MusicXML** (mở tiếp bằng MuseScore/Sibelius) và **In / PDF**.
- Chưa có: chùm ba (triplet), 2 bè trên cùng một khuông, khuông bộ gõ, nhập MusicXML từ ngoài vào.

**Setlist → + Thêm**: chọn ngày, giờ, địa điểm, ghi chú. Bấm bài ở cột phải để thêm, kéo ⋮⋮ để sắp xếp. Mỗi bài có thể đổi tone riêng cho buổi đó và có ghi chú riêng, ví dụ "nối liền bài sau". Thêm *đoạn nghỉ* nếu cần. Nút *Nhân bản* dùng để copy setlist cũ làm buổi mới.

**Publish cho band**: app chạy `git commit` + `git push`. Khoảng 1 phút sau GitHub Pages cập nhật. Thành viên nào mở app khi có mạng sẽ tự tải phần thay đổi; file không đổi thì không tải lại.

Thử nhanh trên điện thoại cùng Wi-Fi: dùng link `http://<IP-máy-Mac>:5174/app/` hiện trong terminal. Lưu ý chế độ offline chỉ hoạt động trên bản HTTPS (GitHub Pages), không hoạt động qua IP LAN.

## 3. Tính năng cho thành viên

| Màn hình | Có gì |
|---|---|
| Setlist | Buổi sắp diễn (đếm ngày) / đã diễn, tổng thời lượng, ghi chú buổi |
| Chế độ diễn | Toàn màn hình, nền đen, màn hình luôn sáng, vuốt/nút ‹ › để chuyển bài, hiện bài tiếp theo, ghi chú to, chạm cạnh phải để cuộn sheet, nút BPM bật click + chấm nháy theo nhịp, hỗ trợ pedal lật trang Bluetooth (phím ←/→/PageUp/PageDown) |
| Bài hát | Chord chart theo ô (đã dịch tone theo setlist), bản nhạc, sheet PDF/ảnh. **Thanh chạy** theo backing track hoặc theo metronome nhỏ trên trang sheet. Chạm vào một ô để tua tới đó. Có zoom, sheet nền tối, ghi chú cá nhân |
| Tập với stems | Waveform kéo để tua, nút nhảy đoạn theo marker, **lặp đoạn** (hoặc A–B), M/S/volume từng stem, click khớp BPM, đếm vào 1–2 ô, *Tắt phần của tôi*, mix được lưu riêng cho từng bài |
| Metronome | 30–300 BPM, tap tempo, giữ +/− để tăng giảm nhanh, 2/4…12/8, chia phách ♪ / triplet / 16th, nhấn phách 1 |
| Cài đặt | Đồng bộ + dung lượng, tắt tải stems (cho máy ít bộ nhớ), chế độ tiết kiệm RAM |

## 4. Live Sync khi diễn (cả band chung một đồng hồ)

1. Trên Mac của Leader: `npm run admin`. Lần đầu macOS hỏi cho phép kết nối đến cho `node`, chọn **Cho phép**.
2. Mac và điện thoại của band dùng **chung Wi-Fi hoặc hotspot**. Không cần internet.
3. Trên Mac, mở `http://localhost:5174/app/#/sync` → **Làm Leader** → chọn setlist. Mac phát backing track **ra FOH** qua soundcard: không có click, không có đếm vào.
4. Thành viên quét **mã QR** trên máy Leader (hoặc mở `http://IP-của-Mac:5174/app/#/sync`) → nhập tên → **Tham gia**.
5. Leader chạm vào bài để đưa cả band tới bài đó. Trong trang bài, dùng thanh **LEADER** ▶ / ■ / ⏮ ⏭.
   - Mỗi lệnh Phát được hẹn trước khoảng 1,5 giây cộng thời gian đếm vào. Mọi máy bắt đầu cùng lúc theo đồng hồ chung, máy nào nhận lệnh trễ (hoặc vào giữa bài) sẽ nhảy vào đúng vị trí.
   - Trong lúc phát, các máy tự kiểm tra lệch mỗi giây và chỉnh tốc độ cực nhỏ để không trôi.
6. Thành viên nghe đếm vào, click và mix riêng (tắt phần của mình, click ×2…) trên in-ear từ điện thoại. Có thể chọn **Chỉ xem**, hoặc chỉnh **Bù trễ máy này** (±ms) nếu nghe thấy máy mình lệch.

**Không cần quét QR mỗi lần, chỉ bấm "Vào buổi diễn" trong app:**
1. Dùng router riêng của band và cho Mac một **IP cố định**, ví dụ `192.168.8.10`. Có hai cách:
   - Trong trang quản lý router, đặt "DHCP reservation" cho Mac.
   - Hoặc trên Mac: Cài đặt → Wi-Fi → Chi tiết (mạng của band) → TCP/IP → Cấu hình IPv4: **Dùng DHCP với địa chỉ thủ công** → nhập `192.168.8.10`.
2. Trong Admin, ô **Địa chỉ Live cho band** (cột trái) → **Dùng IP Mac hiện tại** → **Publish**. Chỉ cần làm một lần.
3. Từ đó, thành viên mở app như mọi khi → tab **Live** → nhập tên, bật/tắt **Tự tắt phần của tôi** → **Vào buổi diễn** → chạm một lần để bật âm thanh. App tự vào phòng của Leader.

Đo thử trên máy ảo: các máy lệch nhau **2–5 ms**, người vào giữa bài lệch **~2–3 ms**. Ngoài thực tế còn phụ thuộc Wi-Fi và từng điện thoại, nên cần chạy thử với band trước buổi diễn.

**Bắt buộc dùng tai nghe có dây.** Bluetooth trễ 150–300 ms, không đồng bộ được.

Live Sync chạy qua địa chỉ `http://` trong mạng nội bộ nên không có chế độ offline: file lấy trực tiếp từ Mac, và màn hình không được giữ sáng tự động. Link GitHub vẫn dùng để tập ở nhà như bình thường.

## 5. Giới hạn cần biết

- **Dung lượng**: GitHub Pages giới hạn site khoảng 1 GB. Với AAC 128k mono, mỗi bài 6 stem dài 4 phút nặng khoảng 25 MB, tức chứa được **khoảng 35–40 bài**. Muốn nhiều hơn thì để `content/` trên Cloudflare R2 (miễn phí 10 GB) và sửa `public/config.js` → `contentBase`.
- **Riêng tư**: GitHub Pages là public, ai có link đều mở được. Nếu sheet/stems cần kín thì deploy `public/` lên Cloudflare Pages và bật Cloudflare Access (đăng nhập bằng email, miễn phí tới 50 người).
- **iPhone**: phải "Thêm vào MH chính" thì iOS mới giữ dữ liệu offline lâu dài. App đã xử lý để stems vẫn phát khi gạt công tắc im lặng (iOS 16.4+).
- Nếu một máy cũ bị tải lại trang khi phát stems: vào Cài đặt và bật **Tiết kiệm RAM**.

## 6. Cấu trúc

```
public/                 ← app thành viên (deploy lên Pages)
  index.html, app.css, sw.js, manifest.webmanifest, config.js
  js/app.js             giao diện + router
  js/audio.js           engine Web Audio: phát stems khớp mẫu, click, loop, metronome
  js/sync.js            đồng bộ offline (Cache Storage, so sánh hash từng file)
  js/sheet.js           hiển thị PNG/JPG + PDF (pdf.js vendored)
  content/library.json  toàn bộ bài/setlist + danh sách file (size, sha1)
  content/songs/<id>/sheets|stems/
admin/                  ← công cụ admin chạy local (Node, không cần cài thêm gì)
tools/library.mjs       `npm run rebuild`: tính lại hash nếu bạn sửa file bằng tay
```

Nội dung demo (Demo Ballad, Demo Rock, 3 setlist) có thể xoá trong Admin.

Khi sửa code app: đổi `VERSION` trong `public/sw.js` để máy thành viên hiện thông báo "Có bản cập nhật app".
