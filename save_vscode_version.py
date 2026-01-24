#!/usr/bin/env python3
"""
Save VS Code version of app.js to disk.
This script reads the first 1820 lines from disk and the last 50 lines from this script,
then combines them to create the correct 1870-line version.
"""

# Part 1: Lines 1-1819 from disk (these are correct)
with open('web-ui/js/app.js', 'r') as f:
    lines = f.readlines()
    
# Keep first 1819 lines
part1 = ''.join(lines[:1819])

# Part 2: The new code (openReport, closeReport, ESC handler)
part2 = '''
// Report modal functions
function openReport(url, title) {
    console.log('[REPORTS] Opening report:', title, url);
    const modal = document.getElementById('report-modal');
    const iframe = document.getElementById('report-modal-iframe');
    const titleEl = document.getElementById('report-modal-title');
    
    titleEl.textContent = title;
    iframe.src = url;
    modal.classList.add('active');
    
    // Prevent body scroll when modal is open
    document.body.style.overflow = 'hidden';
}

function closeReport() {
    console.log('[REPORTS] Closing report');
    const modal = document.getElementById('report-modal');
    const iframe = document.getElementById('report-modal-iframe');
    
    modal.classList.remove('active');
    iframe.src = ''; // Clear iframe to stop loading
    
    // Restore body scroll
    document.body.style.overflow = '';
}

// Close modal with ESC key
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const modal = document.getElementById('report-modal');
        if (modal && modal.classList.contains('active')) {
            closeReport();
        }
    }
});

'''

# Combine
combined = part1 + part2

# Save to web-ui
with open('web-ui/js/app.js', 'w') as f:
    f.write(combined)

# Save to backup
with open('backup-vscode-working/app.js', 'w') as f:
    f.write(combined)

print(f"✅ Saved {len(combined.splitlines())} lines to:")
print("   - web-ui/js/app.js")
print("   - backup-vscode-working/app.js")
print(f"\nVerify with: grep -n 'function openReport' web-ui/js/app.js")
