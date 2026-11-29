# Locket Gold • quyen07

Gói mã nguồn tĩnh kèm tự động đồng bộ từ trang gốc qua GitHub Actions + Vercel.

## Hướng dẫn triển khai (3 bước)

1. **Đưa lên GitHub:** Giải nén toàn bộ thư mục này (bao gồm cả thư mục ẩn `.github/`) và đẩy lên 1 repository GitHub mới.
2. **Bật quyền ghi cho GitHub Actions:** Trên GitHub vào **Settings → Actions → General → Workflow permissions** → chọn **Read and write permissions** → nhấn **Save**.
3. **Kết nối Vercel:** Đăng nhập Vercel, chọn **Add New Project** → nhập repo GitHub vừa tạo → nhấn **Deploy**. Mỗi 1 tiếng (hoặc khi bạn vào tab **Actions → Auto Sync Locket Gold → Run workflow**), `index.html` sẽ tự cập nhật và Vercel tự deploy lại.
