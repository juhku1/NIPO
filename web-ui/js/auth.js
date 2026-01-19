// Simple password protection for dashboard
(function() {
    const CORRECT_PASSWORD = 'CHANGE_THIS_PASSWORD'; // ⚠️ IMPORTANT: Change this to your own secure password!
    const AUTH_KEY = 'nipo_auth_token';
    
    // Check if already authenticated
    const storedToken = localStorage.getItem(AUTH_KEY);
    const correctToken = btoa(CORRECT_PASSWORD); // Simple encoding
    
    if (storedToken === correctToken) {
        return; // Already authenticated
    }
    
    // Show password prompt
    function promptPassword() {
        const password = prompt('Anna salasana päästäksesi dashboardiin:');
        
        if (password === null) {
            // User cancelled
            document.body.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100vh;background:linear-gradient(135deg, #667eea 0%, #764ba2 100%);color:#fff;font-family:sans-serif;"><h1>🔒 Pääsy evätty</h1></div>';
            return;
        }
        
        if (password === CORRECT_PASSWORD) {
            // Correct password
            localStorage.setItem(AUTH_KEY, correctToken);
            location.reload();
        } else {
            // Wrong password
            alert('Väärä salasana! Yritä uudelleen.');
            promptPassword();
        }
    }
    
    promptPassword();
})();
