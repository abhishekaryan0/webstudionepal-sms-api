import "dotenv/config";

async function run() {
  const loginRes = await fetch("http://localhost:5000/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "admin@webstudiosms.com",
      password: "WebstudioAdmin@2026",
    }),
  });

  const cookies = loginRes.headers.get("set-cookie") || "";
  console.log("Login HTTP status:", loginRes.status);

  const supRes = await fetch("http://localhost:5000/api/v1/suppliers", {
    headers: {
      Cookie: cookies,
    },
  });

  const body = await supRes.json();
  console.log("Suppliers API status:", supRes.status);
  console.log("Response body:", JSON.stringify(body, null, 2));
}

run().catch(console.error);
